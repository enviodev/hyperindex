use crate::utils::text::CapitalizedOptions;
use itertools::Itertools;

pub(crate) struct TypeDeclMulti(Vec<TypeDecl>);

impl TypeDeclMulti {
    pub(crate) fn type_declarations(&self) -> &[TypeDecl] {
        &self.0
    }

    pub(crate) fn new(type_declarations: Vec<TypeDecl>) -> Self {
        // TODO: validation
        //no duplicates,
        //all named types accounted for? (maybe don't want this)
        //at least 1 decl
        Self(type_declarations)
    }
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct TypeDecl {
    pub name: String,
    pub type_expr: TypeExpr,
    pub parameters: Vec<String>,
}

impl TypeDecl {
    pub(crate) fn new(name: String, type_expr: TypeExpr, parameters: Vec<String>) -> Self {
        // TODO: name validation
        //validate unique parameters
        Self {
            name,
            type_expr,
            parameters,
        }
    }

    /// Renders a TypeScript type declaration with namespace-qualified references.
    pub(crate) fn to_ts_type_decl(&self, ns: &str) -> String {
        let parameters = if self.parameters.is_empty() {
            "".to_string()
        } else {
            let param_names_joined = self.parameters.iter().join(", ");
            format!("<{param_names_joined}>")
        };
        format!(
            "type {name}{parameters} = {type_expr};",
            name = self.name,
            type_expr = self.type_expr.to_ts_type_string_with_namespace(ns)
        )
    }
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) enum TypeExpr {
    Identifier(TypeIdent),
    Record(Vec<RecordField>),
    Variant(Vec<VariantConstr>),
}

impl TypeExpr {
    /// Renders TypeScript with type references qualified by namespace (e.g., `FuelTypes.Greeter.type5`).
    pub(crate) fn to_ts_type_string_with_namespace(&self, ns: &str) -> String {
        match self {
            Self::Identifier(type_ident) => type_ident.to_ts_type_string_with_namespace(ns),
            Self::Record(fields) => {
                if fields.is_empty() {
                    "{}".to_string()
                } else {
                    let fields_str = fields
                        .iter()
                        .map(|field| {
                            format!(
                                "readonly {}: {}",
                                field.name,
                                field.type_ident.to_ts_type_string_with_namespace(ns)
                            )
                        })
                        .collect::<Vec<String>>()
                        .join("; ");
                    format!("{{ {} }}", fields_str)
                }
            }
            Self::Variant(constructors) => constructors
                .iter()
                .map(|constr| {
                    format!(
                        "{{ case: \"{}\"; payload: {} }}",
                        constr.name,
                        constr.payload.to_ts_type_string_with_namespace(ns)
                    )
                })
                .collect::<Vec<String>>()
                .join(" | "),
        }
    }
}

#[derive(Debug, PartialEq, Eq, Hash, Clone)]
pub(crate) struct RecordField {
    /// The key on the decoded JS object, as the ABI names it.
    pub name: String,
    pub type_ident: TypeIdent,
}

impl RecordField {
    pub(crate) fn new(name: String, type_ident: TypeIdent) -> Self {
        Self { name, type_ident }
    }
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct VariantConstr {
    pub name: String,
    pub payload: TypeIdent, //Not supporting records here but tuples are currently part of
                            //TypeIdent
}

impl VariantConstr {
    pub(crate) fn new(name: String, payload: TypeIdent) -> Self {
        // TODO: validate uppercase name
        Self { name, payload }
    }
}

#[derive(Debug, PartialEq, Clone, Eq, Hash)]
pub(crate) enum TypeIdent {
    Unit,
    ID,
    Int,
    Float,
    BigInt,
    BigDecimal,
    Address,
    String,
    /// A `0x`-prefixed hex string that is always typed `StrictHex` in
    /// TypeScript (Fuel `b256`/`B512`, which were never plain `string`).
    StrictHex,
    /// A `0x`-prefixed hex string typed `Hex` in TypeScript: `StrictHex` only
    /// when config.yaml sets `strict_hex_type: true`, plain `string` otherwise,
    /// so existing projects keep their types.
    Hex,
    Bytes,
    Json,
    Bool,
    Unknown,
    Timestamp,
    //Enums defined in the user's schema
    SchemaEnum(CapitalizedOptions),
    Array(Box<TypeIdent>),
    Option(Box<TypeIdent>),
    //Note: tuple is technically an expression not an identifier
    //but it can be inlined and can contain inline tuples in it's parameters
    //so it's best suited here for its purpose
    Tuple(Vec<TypeIdent>),
    //Inline record with named fields. Used for Solidity structs in event params so
    //that generated types expose named fields (e.g. `commonParams.funder`) instead
    //of positional tuples. Unlike TypeExpr::Record this is inlinable anywhere a
    //TypeIdent is expected.
    Record(Vec<RecordField>),
    GenericParam(String),
    TypeApplication {
        name: String,
        type_params: Vec<TypeIdent>,
    },
}

impl TypeIdent {
    //Simply an ergonomic shorthand
    pub(crate) fn get_expr(self) -> TypeExpr {
        TypeExpr::Identifier(self)
    }

    #[expect(
        clippy::unnecessary_wraps,
        reason = "a shorthand for the arms of a match whose other arms fail"
    )]
    pub(crate) fn get_ok_expr(self) -> anyhow::Result<TypeExpr> {
        Ok(self.get_expr())
    }

    /// Renders TypeScript with type references qualified by namespace (e.g., `FuelTypes.Greeter.type5`).
    /// Generic params render as bare names since they're in scope from the type declaration.
    pub(crate) fn to_ts_type_string_with_namespace(&self, ns: &str) -> String {
        match self {
            Self::TypeApplication { name, type_params } => {
                if type_params.is_empty() {
                    format!("{}.{}", ns, name)
                } else {
                    let params_joined = type_params
                        .iter()
                        .map(|p| p.to_ts_type_string_with_namespace(ns))
                        .join(", ");
                    format!("{}.{}<{}>", ns, name, params_joined)
                }
            }
            // Generic params are in scope from the type declaration, no namespace needed
            Self::GenericParam(name) => name.clone(),
            Self::Array(inner) => {
                inner.to_ts_readonly_array_of(inner.to_ts_type_string_with_namespace(ns))
            }
            Self::Option(inner) => {
                format!("{} | undefined", inner.to_ts_type_string_with_namespace(ns))
            }
            Self::Tuple(types) => {
                let inner = types
                    .iter()
                    .map(|t| t.to_ts_type_string_with_namespace(ns))
                    .join(", ");
                format!("[{}]", inner)
            }
            Self::Record(fields) => {
                // Solidity forbids zero-component structs, so an empty Record
                // here would be a codegen bug.
                if fields.is_empty() {
                    unreachable!(
                        "TypeIdent::Record with zero fields: Solidity forbids zero-component \
                         structs"
                    )
                }
                let inner = fields
                    .iter()
                    .map(|f| {
                        format!(
                            "readonly {}: {}",
                            f.name,
                            f.type_ident.to_ts_type_string_with_namespace(ns)
                        )
                    })
                    .join("; ");
                format!("{{ {} }}", inner)
            }
            // Primitive types don't need namespace resolution
            Self::Unit
            | Self::ID
            | Self::Int
            | Self::Float
            | Self::BigInt
            | Self::BigDecimal
            | Self::Address
            | Self::String
            | Self::StrictHex
            | Self::Hex
            | Self::Bytes
            | Self::Json
            | Self::Bool
            | Self::Unknown
            | Self::Timestamp
            | Self::SchemaEnum(_) => self.to_ts_type_string(),
        }
    }

    /// Recursively builds the TypeScript string representation of the type
    pub(crate) fn to_ts_type_string(&self) -> String {
        match self {
            Self::Unit => "undefined".to_string(),
            Self::Int => "number".to_string(),
            Self::Float => "number".to_string(),
            Self::BigInt => "bigint".to_string(),
            Self::Unknown => "unknown".to_string(),
            Self::BigDecimal => "BigDecimal".to_string(),
            Self::Address => "Address".to_string(),
            Self::String => "string".to_string(),
            Self::StrictHex => "StrictHex".to_string(),
            Self::Hex => "Hex".to_string(),
            Self::Bytes => "Uint8Array".to_string(),
            Self::Json => "JSON".to_string(),
            Self::ID => "string".to_string(),
            Self::Bool => "boolean".to_string(),
            Self::Timestamp => "Date".to_string(),
            Self::Array(inner_type) => {
                inner_type.to_ts_readonly_array_of(inner_type.to_ts_type_string())
            }
            Self::Option(inner_type) => {
                format!("{} | undefined", inner_type.to_ts_type_string())
            }
            Self::Tuple(inner_types) => {
                let inner_types_str = inner_types
                    .iter()
                    .map(|inner_type| inner_type.to_ts_type_string())
                    .collect::<Vec<String>>()
                    .join(", ");
                format!("[{}]", inner_types_str)
            }
            Self::Record(fields) => {
                // Solidity forbids zero-component structs, so an empty Record
                // here would be a codegen bug.
                if fields.is_empty() {
                    unreachable!(
                        "TypeIdent::Record with zero fields: Solidity forbids zero-component \
                         structs"
                    )
                }
                let inner = fields
                    .iter()
                    .map(|f| format!("readonly {}: {}", f.name, f.type_ident.to_ts_type_string()))
                    .join("; ");
                format!("{{ {} }}", inner)
            }
            Self::SchemaEnum(enum_name) => {
                format!("Enum<\"{}\">", enum_name.original)
            }
            Self::GenericParam(name) => name.clone(),
            Self::TypeApplication {
                name,
                type_params: params,
            } => {
                if params.is_empty() {
                    name.clone()
                } else {
                    let params_joined = params.iter().map(|p| p.to_ts_type_string()).join(", ");
                    format!("{name}<{params_joined}>")
                }
            }
        }
    }

    pub(crate) fn get_default_value_typescript(&self) -> String {
        match self {
            Self::Unit | Self::Unknown => "undefined".to_string(),
            Self::Int | Self::Float => "0".to_string(),
            Self::Json => "{}".to_string(),
            Self::BigInt => "0n".to_string(),
            Self::BigDecimal => "// default value not required since BigDecimal doesn't exist on \
                                 contracts for contract import"
                .to_string(),
            Self::Address => "TestHelpers.Addresses.defaultAddress".to_string(),
            Self::String => "\"default string value\"".to_string(),
            Self::StrictHex | Self::Hex => "\"0x\" as const".to_string(),
            Self::Bytes => "new Uint8Array(0)".to_string(),
            Self::ID => "\"my_id\"".to_string(),
            Self::Bool => "false".to_string(),
            Self::Timestamp => "new Date(0)".to_string(),
            Self::Array(_) => "[]".to_string(),
            Self::Option(_) => "null".to_string(),
            Self::SchemaEnum(enum_name) => {
                format!("{}Default", enum_name.uncapitalized)
            }
            Self::Tuple(inner_types) => {
                let inner_types_str = inner_types
                    .iter()
                    .map(|inner_type| inner_type.get_default_value_typescript())
                    .join(", ");
                format!("[{}]", inner_types_str)
            }
            Self::Record(fields) => {
                // Match the other TypeIdent::Record arms: Solidity forbids
                // zero-component structs, so an empty Record here would be a
                // codegen bug. Fail fast instead of silently emitting `{}`.
                if fields.is_empty() {
                    unreachable!(
                        "TypeIdent::Record with zero fields: Solidity forbids zero-component \
                         structs"
                    )
                }
                let inner = fields
                    .iter()
                    .map(|f| {
                        format!(
                            "{}: {}",
                            f.name,
                            f.type_ident.get_default_value_typescript()
                        )
                    })
                    .join(", ");
                format!("{{{inner}}}")
            }
            // TODO: ensure these are defined
            Self::GenericParam(name) => {
                format!("{name}Default")
            }
            Self::TypeApplication { name, type_params } if type_params.is_empty() => {
                format!("{name}Default")
            }
            Self::TypeApplication {
                name,
                type_params: params,
            } => {
                let generics_defaults = params
                    .iter()
                    .filter_map(|p| {
                        if let Self::GenericParam(_) = p {
                            Some(p.get_default_value_typescript())
                        } else {
                            None
                        }
                    })
                    .join(", ");

                let param_defaults_joined = params
                    .iter()
                    .map(|p| p.get_default_value_typescript())
                    .join(", ");

                let default_composed = format!("make{name}Default({param_defaults_joined})");
                if generics_defaults.is_empty() {
                    default_composed
                } else {
                    //if some parameters are generic return a function that takes schemas of those
                    //parameters
                    format!("({generics_defaults}) => {default_composed}")
                }
            }
        }
    }

    /// `readonly` binds to the array type right after it, so an element that
    /// is itself a union or an array needs parentheses:
    /// `readonly readonly bigint[][]` is a syntax error (TS1354).
    fn to_ts_readonly_array_of(&self, element_ts: String) -> String {
        if matches!(self, Self::Option(_) | Self::Array(_)) {
            format!("readonly ({element_ts})[]")
        } else {
            format!("readonly {element_ts}[]")
        }
    }

    pub(crate) fn option(inner_type: Self) -> Self {
        Self::Option(Box::new(inner_type))
    }

    pub(crate) fn array(inner_type: Self) -> Self {
        Self::Array(Box::new(inner_type))
    }
}

#[cfg(test)]
mod tests {
    use std::vec;

    use super::*;
    use pretty_assertions::assert_eq;

    // TypeScript type string tests

    #[test]
    fn test_to_ts_type_string_primitives() {
        assert_eq!(TypeIdent::Unit.to_ts_type_string(), "undefined");
        assert_eq!(TypeIdent::Int.to_ts_type_string(), "number");
        assert_eq!(TypeIdent::Float.to_ts_type_string(), "number");
        assert_eq!(TypeIdent::BigInt.to_ts_type_string(), "bigint");
        assert_eq!(TypeIdent::BigDecimal.to_ts_type_string(), "BigDecimal");
        assert_eq!(TypeIdent::Address.to_ts_type_string(), "Address");
        assert_eq!(TypeIdent::String.to_ts_type_string(), "string");
        assert_eq!(TypeIdent::StrictHex.to_ts_type_string(), "StrictHex");
        assert_eq!(TypeIdent::Hex.to_ts_type_string(), "Hex");
        assert_eq!(TypeIdent::Json.to_ts_type_string(), "JSON");
        assert_eq!(TypeIdent::ID.to_ts_type_string(), "string");
        assert_eq!(TypeIdent::Bool.to_ts_type_string(), "boolean");
        assert_eq!(TypeIdent::Unknown.to_ts_type_string(), "unknown");
        assert_eq!(TypeIdent::Timestamp.to_ts_type_string(), "Date");
    }

    #[test]
    fn test_to_ts_type_string_containers() {
        assert_eq!(
            TypeIdent::array(TypeIdent::Int).to_ts_type_string(),
            "readonly number[]"
        );
        assert_eq!(
            TypeIdent::option(TypeIdent::String).to_ts_type_string(),
            "string | undefined"
        );
        assert_eq!(
            TypeIdent::Tuple(vec![TypeIdent::Int, TypeIdent::Bool]).to_ts_type_string(),
            "[number, boolean]"
        );
        // Nested containers
        assert_eq!(
            TypeIdent::array(TypeIdent::option(TypeIdent::Int)).to_ts_type_string(),
            "readonly (number | undefined)[]"
        );
    }

    #[test]
    fn test_to_ts_type_string_schema_enum() {
        let enum_name = CapitalizedOptions {
            capitalized: "MyEnum".to_string(),
            uncapitalized: "myEnum".to_string(),
            original: "MyEnum".to_string(),
        };
        assert_eq!(
            TypeIdent::SchemaEnum(enum_name).to_ts_type_string(),
            "Enum<\"MyEnum\">"
        );
    }

    #[test]
    fn test_to_ts_type_string_generic_param() {
        assert_eq!(
            TypeIdent::GenericParam("T".to_string()).to_ts_type_string(),
            "T"
        );
    }

    #[test]
    fn test_to_ts_type_string_type_application() {
        assert_eq!(
            TypeIdent::TypeApplication {
                name: "MyType".to_string(),
                type_params: vec![],
            }
            .to_ts_type_string(),
            "MyType"
        );
        assert_eq!(
            TypeIdent::TypeApplication {
                name: "MyGeneric".to_string(),
                type_params: vec![TypeIdent::Int, TypeIdent::String],
            }
            .to_ts_type_string(),
            "MyGeneric<number, string>"
        );
    }
}
