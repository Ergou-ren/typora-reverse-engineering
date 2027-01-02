//! Rust CSV / TSV / Excel table session manager, streaming pagination, sorting,
//! filtering, lightweight cell/row/column mutations, and formula-safe atomic
//! write-back (ADR 0019 `1A`, Issue #206).

mod commands;
mod csv_engine;
mod query;
mod session;
mod sheet;
mod types;
mod xlsx_engine;

pub use commands::*;
pub use session::TableSessionManager;

#[cfg(test)]
use crate::{check_grant, Grants};
#[cfg(test)]
use session::TableManagerInner;
#[cfg(test)]
use std::path::PathBuf;
#[cfg(test)]
use types::{
    TableFilterOp, TableFilterSpec, TableFormat, TableMutation, TableQuerySpec, TableSaveAsOptions,
    TableSaveScope, TableSortDirection, TableSortSpec,
};
#[cfg(test)]
use xlsx_engine::{serialize_xlsx_bytes, ExcelCell};

#[cfg(test)]
mod tests;
