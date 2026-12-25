use anyhow::{Context, Result, anyhow};
use fuel_abi_types::abi::unified_program::{UnifiedProgramABI, UnifiedTypeApplication};
use indexmap::IndexMap;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::PathBuf,
};

use crate::{
    type_schema::{RecordField, TypeDecl, TypeDeclMulti, TypeExpr, TypeIdent, VariantConstr},
    utils::text::Capitalize,
};

pub(crate) const TRANSFER_EVENT_NAME: &str = "Transfer";
pub(crate) const MINT_EVENT_NAME: &str = "Mint";
pub(crate) const BURN_EVENT_NAME: &str = "Burn";
pub(crate) const CALL_EVENT_NAME: &str = "Call";

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct FuelType {
    pub id: usize,
    pub type_decl: TypeDecl,
    pub abi_type_field: String,
}

impl FuelType {
    fn get_event_name(&self) -> String {
        match self.abi_type_field.as_str() {
            "()" => "UnitLog",
            "bool" => "BoolLog",
            "u8" => "U8Log",
            "u16" => "U16Log",
            "u32" => "U32Log",
            "u64" => "U64Log",
            "u128" => "U128Log",
            "raw untyped ptr" => "RawUntypedPtrLog",
            "b256" => "B256Log",
            "str" => "StrLog",
            type_field if type_field.starts_with("str[") => "StrLog",
            type_field if type_field.starts_with("struct ") => type_field
                .strip_prefix("struct ")
                .and_then(|s| s.split("::").last())
                .unwrap_or("StructLog"),
            type_field if type_field.starts_with("enum ") => type_field
                .strip_prefix("enum ")
                .and_then(|s| s.split("::").last())
                .unwrap_or("EnumLog"),
            type_field if type_field.starts_with("(_,") => "TupleLog",
            type_field if type_field.starts_with("[_;") => "ArrayLog",
            _ => "UnknownLog",
        }
        .to_string()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct FuelLog {
    pub id: String,
    pub logged_type: FuelType,
    pub event_name: String,
    pub data_type: TypeIdent,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct FuelAbi {
    pub raw: String,
    program: UnifiedProgramABI,
    /// In the order the ABI declares them, which `envio init` lists them in.
    logs: IndexMap<String, FuelLog>,
    types: BTreeMap<usize, FuelType>,
}

/// The components of each type, both named as the ABI spells them with type
/// arguments filled in, such as `enum std::option::Option<struct Greeting>`.
pub(crate) type FuelTypeComponents = BTreeMap<String, Vec<(String, String)>>;

impl FuelAbi {
    fn decode_program(raw: &str) -> Result<UnifiedProgramABI> {
        Ok(UnifiedProgramABI::from_json_abi(raw)?)
    }

    fn decode_types(program: &UnifiedProgramABI) -> Result<BTreeMap<usize, FuelType>> {
        let mut types_map: BTreeMap<usize, FuelType> = BTreeMap::new();

        //eg "generic T" returns "T" for keyword "generic"
        fn extract_value_after_keyword(keyword: &str, input: &str) -> Option<String> {
            if let Some(start) = input.find(keyword) {
                // Calculate the start position of the value after "keyword"
                let value_start = start + keyword.len();
                // Extract the value and trim any leading/trailing whitespace
                let value = input[value_start..].trim();
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
            None
        }

        fn mk_type_id_name(type_id: usize) -> String {
            format!("type{}", type_id)
        }

        let generic_param_name_map = program
            .types
            .iter()
            .filter_map(|type_decl| {
                let generic_param_name =
                    extract_value_after_keyword("generic", &type_decl.type_field)?;
                Some((type_decl.type_id, generic_param_name.uncapitalize()))
            })
            .collect::<HashMap<usize, String>>();

        let get_unknown_res_type_ident = |type_field: &str| {
            eprintln!("Warning: unhandled Fuel ABI type \"{type_field}\", treating it as unknown");
            TypeIdent::Unknown
        };

        let get_unknown_res_type_expr =
            |type_field| TypeExpr::Identifier(get_unknown_res_type_ident(type_field));

        program
            .types
            .iter()
            .map(|abi_type_decl| {
                if abi_type_decl.type_field.starts_with("generic") {
                    //Generic fields are simple the name of the parameter
                    //like "T", they should not be declared as types in resript
                    return Ok(None);
                }
                let name = mk_type_id_name(abi_type_decl.type_id);

                let get_first_type_param = || match abi_type_decl
                    .type_parameters
                    .clone()
                    .unwrap_or_default()
                    .as_slice()
                {
                    [type_id] => generic_param_name_map.get(type_id).cloned().ok_or_else(|| {
                        anyhow!("type_id '{type_id}' should exist in generic_param_name_map")
                    }),
                    params => Err(anyhow!(
                        "Expected single type param but got {}",
                        params.len()
                    )),
                };

                fn unified_type_application_to_type_ident(
                    unified_type_application: &UnifiedTypeApplication,
                    generic_param_name_map: &HashMap<usize, String>,
                ) -> TypeIdent {
                    let type_ident_name = mk_type_id_name(unified_type_application.type_id);

                    match &unified_type_application.type_arguments {
                        //When there are no type arguments it is a named type or a generic param
                        None => generic_param_name_map
                            .get(&unified_type_application.type_id)
                            .cloned()
                            .map_or(
                                //If the type_id is not a defined generic type it is
                                //a named type
                                TypeIdent::TypeApplication {
                                    name: type_ident_name,
                                    type_params: vec![],
                                },
                                //if the type_id is in the generic_param_name_map
                                //it is a generic param
                                TypeIdent::GenericParam,
                            ),
                        //When there are type arguments it is a generic type
                        Some(typ_args) => {
                            let type_params = typ_args
                                .iter()
                                .map(|ta| {
                                    generic_param_name_map
                                        .get(&ta.type_id)
                                        .cloned()
                                        .map_or_else(
                                            //If the type_id is not a defined generic type it is
                                            //a named type
                                            || {
                                                unified_type_application_to_type_ident(
                                                    ta,
                                                    generic_param_name_map,
                                                )
                                            },
                                            //if the type_id is in the generic_param_name_map
                                            //it is a generic param
                                            TypeIdent::GenericParam,
                                        )
                                })
                                .collect();
                            TypeIdent::TypeApplication {
                                name: type_ident_name,
                                type_params,
                            }
                        }
                    }
                }

                let get_components_name_and_type_ident = || {
                    abi_type_decl
                        .components
                        .clone()
                        .ok_or_else(|| {
                            anyhow!(
                                "Expected type_id '{}' components to be 'Some'",
                                abi_type_decl.type_id
                            )
                        })?
                        .iter()
                        .map(|comp: &UnifiedTypeApplication| {
                            let name = comp.name.clone();
                            Ok((
                                name,
                                unified_type_application_to_type_ident(
                                    comp,
                                    &generic_param_name_map,
                                ),
                            ))
                        })
                        .collect::<Result<Vec<_>>>()
                };

                let type_expr: Result<TypeExpr> = {
                    use TypeIdent::*;
                    match abi_type_decl.type_field.as_str() {
                        "()" => Unit.get_ok_expr(),
                        "bool" => Bool.get_ok_expr(), //Note this is represented as 0 or 1
                        //NOTE: its possible when doing rescript int operations you can
                        //overflow with u32 but its a rare case and likely user will do operation
                        //int ts/js
                        "u8" | "u16" | "u32" => Int.get_ok_expr(),
                        "u64" | "u128" | "u256" | "raw untyped ptr" => BigInt.get_ok_expr(),
                        "b256" | "struct std::b512::B512" => StrictHex.get_ok_expr(),
                        "str" | "struct std::string::String" => String.get_ok_expr(),
                        type_field if type_field.starts_with("str[") => String.get_ok_expr(),
                        "struct std::vec::Vec" => Array(Box::new(GenericParam(
                            get_first_type_param()
                                .context("Failed getting param for struct Vec")?,
                        )))
                        .get_ok_expr(),
                        // It's decoded as Uint8Array, but we don't have a schema for it yet
                        "struct std::bytes::Bytes" => Unknown.get_ok_expr(),
                        type_field if type_field.starts_with("struct ") => {
                            let record_fields = get_components_name_and_type_ident()
                                .context(format!(
                                    "Failed getting name and identifier from components for \
                                     {type_field}",
                                ))?
                                .into_iter()
                                .map(|(name, type_ident)| RecordField::new(name, type_ident))
                                .collect();
                            Ok(TypeExpr::Record(record_fields))
                        }
                        type_field if type_field.starts_with("enum ") => {
                            let constructors = get_components_name_and_type_ident()
                                .context(format!(
                                    "Failed getting name and identifier from components for \
                                     {type_field}",
                                ))?
                                .into_iter()
                                .map(|(name, type_ident)| VariantConstr::new(name, type_ident))
                                .collect();
                            Ok(TypeExpr::Variant(constructors))
                        }
                        type_field if type_field.starts_with("(_,") => {
                            let tuple_types = get_components_name_and_type_ident()
                                .context(format!(
                                    "Failed getting name and identifier from components for tuple \
                                     {type_field}",
                                ))?
                                .into_iter()
                                .map(|(_name, type_ident)| type_ident)
                                .collect();

                            TypeIdent::Tuple(tuple_types).get_ok_expr()
                        }
                        type_field if type_field.starts_with("[_;") => {
                            let components =
                                get_components_name_and_type_ident().context(format!(
                                    "Failed getting name and identifier from components for \
                                     {type_field}",
                                ))?;
                            let element_name_and_type_ident = components
                                .first()
                                .ok_or_else(|| anyhow!("Missing array element type component"))?;
                            Array(Box::new(element_name_and_type_ident.1.clone())).get_ok_expr()
                        }
                        type_field => {
                            //Unknown
                            Ok(get_unknown_res_type_expr(type_field))
                        }
                    }
                };

                let type_params = abi_type_decl
                    .type_parameters
                    .as_ref()
                    .map_or(Ok(vec![]), |tps| {
                        tps.iter()
                            .map(|tp| {
                                generic_param_name_map
                                    .get(tp)
                                    .ok_or_else(|| {
                                        anyhow!(
                                            "param name for type_id {tp} should exist in \
                                         generic_param_name_map"
                                        )
                                    })
                                    .cloned()
                            })
                            .collect::<Result<Vec<_>>>()
                    })
                    .context(format!(
                        "Failed getting type paramater names for type_id '{}'",
                        abi_type_decl.type_id
                    ))?;

                Ok(Some(FuelType {
                    id: abi_type_decl.type_id,
                    abi_type_field: abi_type_decl.type_field.clone(),
                    type_decl: TypeDecl::new(name, type_expr?, type_params),
                }))
            })
            .collect::<Result<Vec<Option<FuelType>>>>()
            .context("Failed getting type declarations from fuel abi")?
            .into_iter()
            //Filter out None values since these are declarations we don't want (ie generics)
            .flatten()
            .for_each(|v| {
                types_map.insert(v.id, v);
            });

        Ok(types_map)
    }

    fn get_type_application(
        abi_application: &UnifiedTypeApplication,
        types: &BTreeMap<usize, FuelType>,
    ) -> Result<TypeIdent> {
        let fuel_type = types
            .get(&abi_application.type_id)
            .context("Failed to get logged type")?;
        Ok(TypeIdent::TypeApplication {
            name: fuel_type.type_decl.name.clone(),
            type_params: match &abi_application.type_arguments {
                Some(vec) => vec
                    .iter()
                    .map(|a| Self::get_type_application(a, types))
                    .collect::<Result<Vec<_>>>()?,
                None => vec![],
            },
        })
    }

    fn decode_logs(
        program: &UnifiedProgramABI,
        types: &BTreeMap<usize, FuelType>,
    ) -> Result<IndexMap<String, FuelLog>> {
        let mut logs_map: IndexMap<String, FuelLog> = IndexMap::new();
        let mut names_count: HashMap<String, u8> = HashMap::new();

        if let Some(logged_types) = &program.logged_types {
            for abi_log in logged_types.iter() {
                let id = abi_log.log_id.clone();
                let type_id = abi_log.application.type_id;
                let logged_type = types.get(&type_id).context("Failed to get logged type")?;

                let event_name = {
                    // Since Event name doesn't consider the type children, there might be duplications.
                    // Prevent it by adding a postfix when an even_name appears more than one time
                    let mut event_name = logged_type.get_event_name();
                    let event_name_count = names_count.get(&event_name).unwrap_or(&0);
                    let event_name_count = event_name_count + 1;
                    if event_name_count > 1 {
                        event_name = format!("{event_name}{}", event_name_count)
                    }
                    names_count.insert(event_name.clone(), event_name_count);
                    event_name
                };

                logs_map.insert(
                    id.clone(),
                    FuelLog {
                        id,
                        event_name,
                        data_type: Self::get_type_application(&abi_log.application, types)?,
                        logged_type: logged_type.clone(),
                    },
                );
            }
        } else {
            Err(anyhow!("ABI doesn't contained defined logged types"))?
        }

        Ok(logs_map)
    }

    pub(crate) fn parse(path_buf: PathBuf) -> Result<Self> {
        let path = path_buf
            .to_str()
            .context("The ABI file path is invalid Unicode")?
            .to_string();
        let raw = fs::read_to_string(&path_buf)
            .context(format!("Failed to read Fuel ABI file at \"{}\"", path))?;
        Self::parse_raw(path_buf, raw)
    }

    pub(crate) fn parse_raw(path_buf: PathBuf, raw: String) -> Result<Self> {
        let path = path_buf
            .to_str()
            .context("The ABI file path is invalid Unicode")?
            .to_string();
        let program = Self::decode_program(&raw).context(format!(
            "Failed to decode Fuel ABI file at \"{}\". Make sure you built your program with the \
             forc v0.33.0 or higher.",
            path
        ))?;
        let types = Self::decode_types(&program).context(format!(
            "Failed to decode types of Fuel ABI file at \"{}\"",
            path
        ))?;
        let logs = Self::decode_logs(&program, &types).context(format!(
            "Failed to decode logs of Fuel ABI file at \"{}\"",
            path
        ))?;
        Ok(Self {
            raw,
            program,
            logs,
            types,
        })
    }

    pub(crate) fn get_log(&self, log_id: &String) -> Result<FuelLog> {
        match self.logs.get(log_id) {
            Some(log) => Ok(log.clone()),
            None => Err(anyhow!("ABI doesn't contain logged type with id {log_id}")),
        }
    }

    /// The name of the type `log_id` logs. Adds the types it is made of to
    /// `types`.
    pub(crate) fn logged_type_name(
        &self,
        log_id: &str,
        types: &mut FuelTypeComponents,
    ) -> Result<String> {
        let logged = self
            .program
            .logged_types
            .iter()
            .flatten()
            .find(|logged| logged.log_id == log_id)
            .with_context(|| format!("ABI doesn't contain logged type with id {log_id}"))?;
        self.concrete_type_name(&logged.application, &HashMap::new(), types)
    }

    fn concrete_type_name(
        &self,
        application: &UnifiedTypeApplication,
        generics: &HashMap<usize, String>,
        types: &mut FuelTypeComponents,
    ) -> Result<String> {
        if let Some(argument) = generics.get(&application.type_id) {
            return Ok(argument.clone());
        }
        let declaration = self
            .program
            .types
            .iter()
            .find(|declaration| declaration.type_id == application.type_id)
            .with_context(|| format!("ABI doesn't contain type {}", application.type_id))?;
        let arguments = application
            .type_arguments
            .iter()
            .flatten()
            .map(|argument| self.concrete_type_name(argument, generics, types))
            .collect::<Result<Vec<_>>>()?;
        let own_generics = declaration
            .type_parameters
            .iter()
            .flatten()
            .copied()
            .zip(arguments.iter().cloned())
            .collect();
        let components = declaration
            .components
            .iter()
            .flatten()
            .map(|component| {
                Ok((
                    component.name.clone(),
                    self.concrete_type_name(component, &own_generics, types)?,
                ))
            })
            .collect::<Result<Vec<_>>>()?;
        let declared = &declaration.type_field;
        let component_types = components.iter().map(|(_, type_name)| type_name.as_str());
        let name = if declared.starts_with("(_") {
            format!("({})", component_types.collect::<Vec<_>>().join(", "))
        } else if let (Some(length), Some((_, element))) =
            (declared.strip_prefix("[_"), components.first())
        {
            format!("[{element}{length}")
        } else if arguments.is_empty() {
            declared.clone()
        } else {
            format!("{declared}<{}>", arguments.join(", "))
        };
        if !components.is_empty()
            || declared.starts_with("struct ")
            || declared.starts_with("enum ")
        {
            types.insert(name.clone(), components);
        }
        Ok(name)
    }

    pub(crate) fn get_type_by_struct_name(&self, struct_name: String) -> Result<FuelType> {
        match self
            .program
            .types
            .iter()
            .find(|t| match t.type_field.strip_prefix("struct ") {
                Some(path) => path.split("::").last() == Some(struct_name.as_str()),
                None => match t.type_field.strip_prefix("enum ") {
                    Some(path) => path.split("::").last() == Some(struct_name.as_str()),
                    None => false,
                },
            }) {
            Some(t) => self
                .types
                .get(&t.type_id)
                .cloned()
                .context(format!("Couldn't find decoded type for id {}", t.type_id)),
            None => Err(anyhow!(
                "ABI doesn't contain type for the struct {struct_name}"
            )),
        }
    }

    pub(crate) fn get_log_by_type(&self, type_id: usize) -> Result<FuelLog> {
        self.logs
            .values()
            .find(|&log| log.logged_type.id == type_id)
            .cloned()
            .ok_or_else(|| anyhow!("Failed to find log by type id {type_id}"))
    }

    pub(crate) fn get_logs(&self) -> Vec<FuelLog> {
        self.logs.values().cloned().collect()
    }

    pub(crate) fn to_type_decl_multi(&self) -> TypeDeclMulti {
        let type_declerations = self.types.values().map(|t| t.type_decl.clone()).collect();

        TypeDeclMulti::new(type_declerations)
    }
}

#[cfg(test)]
mod tests {
    use super::FuelAbi;
    use std::path::PathBuf;

    #[test]
    fn logs_keep_the_order_the_abi_declares_them_in() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("test/abis/greeter-abi.json");
        let log_ids_per_parse: Vec<Vec<String>> = (0..20)
            .map(|_| {
                FuelAbi::parse(path.clone())
                    .expect("the greeter ABI parses")
                    .get_logs()
                    .into_iter()
                    .map(|log| log.id)
                    .collect()
            })
            .collect();
        let abi_order = vec![
            "4485582493926303652".to_string(),
            "5679770223941778533".to_string(),
            "5586735131546214350".to_string(),
        ];
        assert_eq!(log_ids_per_parse, vec![abi_order; 20]);
    }
}
