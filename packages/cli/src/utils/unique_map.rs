use anyhow::anyhow;
use std::collections::BTreeMap;

pub(crate) fn try_insert<K, V>(map: &mut BTreeMap<K, V>, key: K, val: V) -> anyhow::Result<()>
where
    K: Ord + std::fmt::Display,
{
    match map.get(&key) {
        //If value exists, error without updating
        Some(_) => Err(anyhow!("{} already exists, cannot have duplicates", key,)),
        None => {
            //If not insert it
            map.insert(key, val);
            Ok(())
        }
    }
}

pub(crate) fn from_vec_no_duplicates<K, V>(v: Vec<(K, V)>) -> anyhow::Result<BTreeMap<K, V>>
where
    K: Ord + std::fmt::Display,
{
    let mut map = BTreeMap::new();

    for (key, val) in v {
        try_insert(&mut map, key, val)?
    }

    Ok(map)
}
