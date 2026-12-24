use hypersync_client::net_types;

use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField};

pub(super) fn field_selection(
    block: &[EvmBlockField],
    transaction: &[EvmTransactionField],
    log: &[net_types::LogField],
) -> net_types::FieldSelection {
    net_types::FieldSelection {
        block: block.iter().copied().map(Into::into).collect(),
        transaction: transaction.iter().copied().map(Into::into).collect(),
        log: log.iter().copied().collect(),
        trace: Default::default(),
    }
}

macro_rules! field_enum_convert {
    ($local:ty, $remote:ty, [$($variant:ident),* $(,)?]) => {
        impl From<$local> for $remote {
            fn from(field: $local) -> Self {
                match field { $( <$local>::$variant => <$remote>::$variant, )* }
            }
        }
    };
}

field_enum_convert!(
    EvmBlockField,
    net_types::BlockField,
    [
        Number,
        Hash,
        ParentHash,
        Nonce,
        Sha3Uncles,
        LogsBloom,
        TransactionsRoot,
        StateRoot,
        ReceiptsRoot,
        Miner,
        Difficulty,
        TotalDifficulty,
        ExtraData,
        Size,
        GasLimit,
        GasUsed,
        Timestamp,
        Uncles,
        BaseFeePerGas,
        BlobGasUsed,
        ExcessBlobGas,
        ParentBeaconBlockRoot,
        WithdrawalsRoot,
        L1BlockNumber,
        SendCount,
        SendRoot,
        MixHash,
    ]
);

field_enum_convert!(
    EvmTransactionField,
    net_types::TransactionField,
    [
        From,
        Gas,
        GasPrice,
        Hash,
        Input,
        Nonce,
        To,
        TransactionIndex,
        Value,
        V,
        R,
        S,
        YParity,
        MaxPriorityFeePerGas,
        MaxFeePerGas,
        AccessList,
        AuthorizationList,
        MaxFeePerBlobGas,
        BlobVersionedHashes,
        CumulativeGasUsed,
        EffectiveGasPrice,
        GasUsed,
        ContractAddress,
        LogsBloom,
        Type,
        Root,
        Status,
        L1Fee,
        L1GasPrice,
        L1GasUsed,
        L1FeeScalar,
        GasUsedForL1,
    ]
);
