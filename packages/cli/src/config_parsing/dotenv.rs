//! Reads a `.env` file the way the `dotenv` npm package (16.4.5) does, which
//! envio used to load handlers' `process.env` with: a project's `.env` keeps
//! reading the same after the move to Rust. Its parser is one regex, ported
//! here. Original code is BSD-2-Clause, © Scott Motte.
//!
//! What that means for a line:
//! - `KEY=value`, `export KEY=value` or `KEY: value`, the name made of letters,
//!   digits, `_`, `.` and `-`.
//! - An unquoted value runs to the end of the line or a `#`, trimmed, and is
//!   taken as written: a quote or a `$` inside it is just a character.
//! - A value in `'`, `"` or `` ` `` may span lines. Inside `"`, `\n` and `\r`
//!   are a newline and a carriage return; nothing else is escaped.
//! - A line that doesn't fit is skipped, not an error. A later line wins over
//!   an earlier one with the same name.

use std::{
    collections::BTreeMap,
    fmt, io,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use regex::Regex;

/// `dotenv`'s `LINE`, in the regex crate's syntax: `\w` is ASCII there.
static LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?m)^\s*(?:export\s+)?([A-Za-z0-9_.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$"#,
    )
    .expect("the .env line pattern is valid")
});

/// The variables a `.env` file sets, by name.
pub(crate) type EnvMap = BTreeMap<String, String>;

/// A `.env` file that couldn't be read. Its content never fails: a line that
/// doesn't parse is skipped.
#[derive(Debug)]
pub(crate) struct Error {
    pub(crate) source: io::Error,
    pub(crate) path: PathBuf,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(
            f,
            "error reading '{}': {}",
            self.path.display(),
            self.source
        )
    }
}

/// The variables the `.env` file at `path` sets. Only the file is read: the
/// process environment is neither consulted nor changed.
pub(crate) fn from_path(path: impl AsRef<Path>) -> Result<EnvMap, Error> {
    let path = path.as_ref();
    std::fs::read_to_string(path)
        .map(|text| parse(&text))
        .map_err(|source| Error {
            source,
            path: path.to_owned(),
        })
}

/// `dotenv.parse`.
pub(crate) fn parse(text: &str) -> EnvMap {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    LINE.captures_iter(&text)
        .map(|line| {
            let name = line[1].to_string();
            let value = line.get(2).map_or("", |value| value.as_str()).trim();
            (name, unquote(value))
        })
        .collect()
}

/// A value without the quotes around it; inside `"`, with `\n` and `\r`
/// turned into the characters they name.
fn unquote(value: &str) -> String {
    let Some(quote) = value
        .chars()
        .next()
        .filter(|c| matches!(c, '\'' | '"' | '`'))
    else {
        return value.to_string();
    };
    let inner = if value.len() >= 2 && value.ends_with(quote) {
        &value[1..value.len() - 1]
    } else {
        value
    };
    if quote == '"' {
        inner.replace("\\n", "\n").replace("\\r", "\r")
    } else {
        inner.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(text: &str) -> Vec<(&'static str, String)> {
        parse(text)
            .into_iter()
            .map(|(name, value)| (&*name.leak(), value))
            .collect()
    }

    /// Each case is what `require("dotenv").parse` returns for the same text.
    #[test]
    fn reads_a_file_as_the_dotenv_npm_package_does() {
        let text = r#"
# a comment
BASIC=basic
SPACED =  spaced out
EMPTY=
QUOTE_INSIDE=it's
DOLLAR=pa$sw$rd
URL=https://example.com/path?x=1 # trailing comment
HASH_GLUED=abc#def
SINGLE='single $NOT'
DOUBLE="line\nbreak"
SINGLE_ESCAPE='no\nbreak'
BACKTICK=`back 'tick' "quote"`
MULTILINE="first
second"
export EXPORTED=yes
YAML: colon
DOT.AND-DASH=ok
not a line at all
=no name
DUPLICATE=first
DUPLICATE=second
UNCLOSED="open
ESC_QUOTE="say \"hi\""
TABS=	tabbed	
"#;
        assert_eq!(
            parsed(text),
            vec![
                ("BACKTICK", r#"back 'tick' "quote""#.to_string()),
                ("BASIC", "basic".to_string()),
                ("DOLLAR", "pa$sw$rd".to_string()),
                ("DOT.AND-DASH", "ok".to_string()),
                ("DOUBLE", "line\nbreak".to_string()),
                ("DUPLICATE", "second".to_string()),
                ("EMPTY", String::new()),
                ("ESC_QUOTE", r#"say \"hi\""#.to_string()),
                ("EXPORTED", "yes".to_string()),
                ("HASH_GLUED", "abc".to_string()),
                ("MULTILINE", "first\nsecond".to_string()),
                ("QUOTE_INSIDE", "it's".to_string()),
                ("SINGLE", "single $NOT".to_string()),
                ("SINGLE_ESCAPE", r"no\nbreak".to_string()),
                ("SPACED", "spaced out".to_string()),
                ("TABS", "tabbed".to_string()),
                ("UNCLOSED", "\"open".to_string()),
                ("URL", "https://example.com/path?x=1".to_string()),
                ("YAML", "colon".to_string()),
            ]
        );
    }

    #[test]
    fn reads_windows_line_endings() {
        assert_eq!(
            parsed("A=1\r\nB=\"x\r\ny\"\r\n"),
            vec![("A", "1".to_string()), ("B", "x\ny".to_string())]
        );
    }

    #[test]
    fn a_missing_file_is_an_error_naming_it() {
        let error = from_path("/this/path/does/not/exist/.env").unwrap_err();
        assert_eq!(
            (error.source.kind(), error.path),
            (
                io::ErrorKind::NotFound,
                PathBuf::from("/this/path/does/not/exist/.env")
            )
        );
    }
}
