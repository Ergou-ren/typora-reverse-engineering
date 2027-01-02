//! Local SQLite metadata database (ADR 0005): schema migrations with backup &
//! restore, document identity (path + background SHA-256 reconciliation), and
//! per-document reading state.
//!
//! Only Rust touches `metadata.sqlite` via a single dedicated writer thread in
//! WAL mode. If opening or migrating the database fails, `MetadataState` enters
//! an unavailable state so the application still starts normally and every
//! command returns an explicit error.

pub mod epub_search;
pub mod md_index;
pub mod pdf_search;
pub mod schema;
pub mod text_norm;

mod annotations;
mod commands;
mod documents;
mod state;
mod types;
mod validation;
mod worker;

pub use commands::*;
pub use state::MetadataState;
pub use types::EVENT_MD_INDEX_UPDATED;

#[cfg(test)]
use crate::Grants;
#[cfg(test)]
use annotations::*;
#[cfg(test)]
use documents::*;
#[cfg(test)]
use pdf_search::*;
#[cfg(test)]
use rusqlite::{Connection, TransactionBehavior};
#[cfg(test)]
use schema::{Migration, MIGRATIONS};
#[cfg(test)]
use serde_json::Value;
#[cfg(test)]
use sha2::Digest;
#[cfg(test)]
use std::fs::File;
#[cfg(test)]
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::{mpsc, Mutex};
#[cfg(test)]
use types::*;
#[cfg(test)]
use validation::*;

#[cfg(test)]
mod tests;
