# Adapter undo grouping and teardown ownership design

> **已被取代（2026-12-05）**：本文档属于"macOS 原生 + Rust 共享核心"路线，该路线已被 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md) 取代，仅作为历史记录保留。

Undo grouping/coalescing is adapter-owned; Rust core owns canonical edit transactions and inverse data, not UI grouping policy. Selection restoration is transaction metadata. Structural intent ownership remains single-owner and must not be duplicated by undo grouping. Teardown ownership: adapter boundary owns lease lifecycle and must release each lease exactly once; FFI/core owns underlying document memory. Unknown, stale, double-released, closed, or torn-down leases hard-fail. Teardown revokes acquisition and prevents further commit. This is frozen controlled-harness design, not production integration.
