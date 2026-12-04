#ifndef TYPORA_CORE_H
#define TYPORA_CORE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * FFI contract:
 * - Strings are UTF-8 byte slices passed as pointer + length; they are not NUL-terminated.
 * - Null byte pointers are valid only when their matching length is zero.
 * - Document pointers returned by typora_core_document_new/parse are owned by the caller and
 *   must be freed exactly once with typora_core_document_free.
 * - CoreByteBuffer outputs are owned by the caller and must be freed exactly once with
 *   typora_core_byte_buffer_free.
 * - Canonical and visual span ends are exclusive UTF-8 byte offsets. Visual offsets refer to the
 *   projected visual text for the same caret state, not to canonical source.
 * - Document handles are not thread-safe or reentrant. The platform adapter must serialize all calls
 *   on one handle and must not call edit/projection APIs concurrently from multiple threads.
 * - ABI version 2 is additive: inline construct sidecar APIs may be ignored by older clients.
 * - Stable projection role codes: 0 text, 1 strong-open, 2 strong-content, 3 strong-close,
 *   4 block-marker, 5 blank, 6 line-ending, 7 emphasis-open, 8 emphasis-content,
 *   9 emphasis-close, 10 link-open, 11 link-label, 12 link-close-bracket,
 *   13 link-open-paren, 14 link-destination, 15 link-close-paren,
 *   16 inline-code-open, 17 inline-code-content, 18 inline-code-close.
 *   Visibility: 0 visible, 1 hidden-when-idle,
 *   2 expanded-at-caret. Hidden ranges have empty visual ranges.
 * - Serialization/edit functions return 1 on success or a nonpositive error. Projection write returns
 *   a nonnegative written count on success or a negative error. Error codes: 0 invalid argument;
 *   -1 invalid UTF-8; -2 invalid edit range; -3 non-boundary UTF-8 edit offset; -4 output capacity too small;
 *   -5 visual range would cross hidden syntax without safe structural ownership.
 * - Legacy shadow APIs also use -6 as an overloaded generic structural fail-closed status.
 *   Additive shadow-only v2 status/write APIs preserve nonnegative count semantics but return
 *   detailed CORE_SHADOW_ERROR_* values instead. The parallel-array snapshot remains non-atomic;
 *   stale snapshot/version is reserved for a future handle-based ABI.
 */

#define CORE_SHADOW_ERROR_INVALID_VISUAL_RANGE (-102)
#define CORE_SHADOW_ERROR_CAPACITY (-104)
#define CORE_SHADOW_ERROR_CROSSES_HIDDEN_OWNERSHIP (-105)
#define CORE_SHADOW_ERROR_NON_EXACT_STRUCTURAL_INTERSECTION (-106)
#define CORE_SHADOW_ERROR_NON_SPANNING_STRUCTURAL_PLANNER (-107)
#define CORE_SHADOW_ERROR_NO_CONSTRUCT_OR_UNSUPPORTED (-108)
#define CORE_SHADOW_ERROR_MIXED_NESTED_CONTAINERS (-109)
#define CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION (-110)
#define CORE_SHADOW_ERROR_CONSUMED_INTENT_LEASE (-111)
#define CORE_SHADOW_ERROR_INVALID_INTENT_LEASE (-112)
#define CORE_PROJECTION_MODEL_LEGACY (1)
#define CORE_PROJECTION_MODEL_EXPLICIT_SHADOW (2)
#define CORE_PROJECTION_COMMIT_REJECT_UNSUPPORTED_MODEL (-113)
#define CORE_PROJECTION_COMMIT_REJECT_SAME_MODEL (-114)
#define CORE_PROJECTION_COMMIT_REJECT_UNIMPLEMENTED (-115)
#define CORE_SHADOW_ERROR_NO_EXACT_CANONICAL_VISUAL_MAPPING (-116)
#define CORE_SHADOW_ERROR_AMBIGUOUS_VISUAL_CANONICAL_MAPPING (-117)
#define CORE_SHADOW_PROVENANCE_UNKNOWN 0
#define CORE_SHADOW_PROVENANCE_MOUSE 1
#define CORE_SHADOW_PROVENANCE_KEYBOARD 2
#define CORE_SHADOW_PROVENANCE_ACCESSIBILITY 3
#define CORE_SHADOW_PROVENANCE_PROGRAMMATIC 4
#define CORE_SHADOW_INTENT_DEFAULT 0
#define CORE_SHADOW_INTENT_LITERAL_VISIBLE 1
#define CORE_SHADOW_INTENT_EXPLICIT_STRUCTURAL 2
#define CORE_SHADOW_INTENT_ENTRY_KEYBOARD_ONE_SHOT 1
#define CORE_SHADOW_INTENT_ENTRY_ACCESSIBILITY_ACTION 2
#define CORE_SHADOW_INTENT_ENTRY_CONTEXT_MENU 3
#define CORE_SHADOW_INTENT_ENTRY_COMMAND_PALETTE 4
#define CORE_SHADOW_INTENT_ENTRY_PROGRAMMATIC_API 5


typedef struct {
    uint8_t *ptr;
    size_t len;
    size_t capacity;
} CoreByteBuffer;

typedef struct {
    size_t canonical_start;
    size_t canonical_end;
    size_t visual_start;
    size_t visual_end;
    int32_t role;
    int32_t visibility;
    size_t block_index;
} CoreSyntaxSpan;

/* Inline construct ownership sidecar (additive ABI v2). Family codes:
 * 0 strong, 1 emphasis, 2 inline-code. Canonical ranges are exact byte ownership;
 * overlapping content ranges represent nested memberships. Visual ranges are caret-state-specific.
 * Existing CoreSyntaxSpan
 * role remains the priority visual role and is not a bitmask.
 */
typedef struct {
    int32_t family;
    size_t open_start;
    size_t open_end;
    size_t content_start;
    size_t content_end;
    size_t close_start;
    size_t close_end;
    size_t open_visual_start;
    size_t open_visual_end;
    size_t content_visual_start;
    size_t content_visual_end;
    size_t close_visual_start;
    size_t close_visual_end;
    int32_t expanded;
} CoreInlineConstruct;

#define CORE_SEGMENTED_RANGE_OWNERSHIP 1
#define CORE_SEGMENTED_RANGE_CONTENT 2
#define CORE_SEGMENTED_RANGE_CONTAINER_MARKER_HOLE 3
#define CORE_SEGMENTED_RANGE_LINE_ENDING 4
#define CORE_SEGMENTED_RANGE_SELECTION_UNION 5
#define CORE_SEGMENTED_RANGE_SELECTION_MEMBERSHIP 6
#define CORE_SEGMENTED_RANGE_STRUCTURAL_DELETE 7

typedef struct {
    size_t construct_index;
    int32_t kind;
    size_t canonical_start;
    size_t canonical_end;
} CoreSegmentedRange;

void typora_core_byte_buffer_free(CoreByteBuffer buffer);
void *typora_core_document_new(const uint8_t *source, size_t source_len);
void *typora_core_document_parse(const uint8_t *source, size_t source_len);
void typora_core_document_free(void *document);
int32_t typora_core_document_serialize(const void *document, CoreByteBuffer *out);
int32_t typora_core_document_apply_edit(
    void *document,
    size_t start,
    size_t end,
    const uint8_t *replacement,
    size_t replacement_len,
    size_t *inverse_start,
    size_t *inverse_end,
    CoreByteBuffer *inverse_replacement
);
int32_t typora_core_document_insert(
    void *document,
    size_t offset,
    const uint8_t *replacement,
    size_t replacement_len,
    size_t *inverse_start,
    size_t *inverse_end,
    CoreByteBuffer *inverse_replacement
);
int32_t typora_core_document_delete(
    void *document,
    size_t start,
    size_t end,
    size_t *inverse_start,
    size_t *inverse_end,
    CoreByteBuffer *inverse_replacement
);
int32_t typora_core_document_projected_text(const void *document, intptr_t caret_offset, CoreByteBuffer *out);
int32_t typora_core_document_shadow_projected_text(const void *document, intptr_t caret_offset, CoreByteBuffer *out);
int32_t typora_core_document_visual_offset_for_canonical(
    const void *document,
    intptr_t caret_offset,
    size_t canonical_offset,
    size_t *out
);
int32_t typora_core_document_canonical_offset_for_visual(
    const void *document,
    intptr_t caret_offset,
    size_t visual_offset,
    size_t *out
);
int32_t typora_core_document_canonical_range_for_visual(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end,
    size_t *out_start,
    size_t *out_end
);
size_t typora_core_document_projection_span_count(const void *document, intptr_t caret_offset);
int32_t typora_core_document_projection_write(
    const void *document,
    intptr_t caret_offset,
    CoreSyntaxSpan *out,
    size_t capacity
);
int32_t typora_core_abi_version(void);
size_t typora_core_document_inline_construct_count(const void *document, intptr_t caret_offset);
int32_t typora_core_document_inline_construct_write(
    const void *document,
    intptr_t caret_offset,
    CoreInlineConstruct *out,
    size_t capacity
);

size_t typora_core_document_inline_construct_shadow_count(const void *document, intptr_t caret_offset);
int32_t typora_core_document_inline_construct_shadow_write(
    const void *document,
    intptr_t caret_offset,
    CoreInlineConstruct *out,
    size_t capacity
);
size_t typora_core_document_shadow_projection_span_count(const void *document, intptr_t caret_offset);
int32_t typora_core_document_shadow_projection_write(
    const void *document,
    intptr_t caret_offset,
    CoreSyntaxSpan *out,
    size_t capacity
);
size_t typora_core_document_segmented_shadow_range_count(const void *document, intptr_t caret_offset);
int32_t typora_core_document_segmented_shadow_range_write(
    const void *document,
    intptr_t caret_offset,
    CoreSegmentedRange *out,
    size_t capacity
);

int32_t typora_core_document_segmented_shadow_selection_count(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_document_segmented_shadow_selection_write(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);
int32_t typora_core_document_segmented_shadow_structural_delete_count(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_document_segmented_shadow_structural_delete_write(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);

int32_t typora_core_document_segmented_shadow_selection_status_v2(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_document_segmented_shadow_selection_write_v2(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);
int32_t typora_core_document_segmented_shadow_structural_delete_status_v2(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_document_segmented_shadow_structural_delete_write_v2(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);

int32_t typora_core_document_segmented_shadow_selection_status_intent(
    const void *document, intptr_t caret_offset, size_t visual_start, size_t visual_end,
    int32_t provenance, int32_t intent
);
int32_t typora_core_document_segmented_shadow_selection_write_intent(
    const void *document, intptr_t caret_offset, size_t visual_start, size_t visual_end,
    int32_t provenance, int32_t intent, CoreSegmentedRange *out, size_t capacity
);
int32_t typora_core_document_segmented_shadow_structural_status_intent(
    const void *document, intptr_t caret_offset, size_t visual_start, size_t visual_end,
    int32_t provenance, int32_t intent
);

/* Shadow-only one-shot explicit structural intent lease. The opaque handle records
 * document identity/revision/caret/exact visual range/provenance/entry action, but does
 * not own or borrow document data and is independent from snapshot leases. Ordinary
 * selection provenance cannot create a lease; callers must use an explicit entry
 * constant. Consume APIs are single-use and consume even when the planner rejects.
 */
void *typora_core_shadow_intent_lease_acquire(
    const void *document,
    intptr_t caret_offset,
    size_t visual_start,
    size_t visual_end,
    int32_t provenance,
    int32_t entry
);
void typora_core_shadow_intent_lease_release(void *lease);
int32_t typora_core_shadow_intent_lease_validate(
    const void *document,
    void *lease,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_shadow_intent_lease_structural_status_consume(
    const void *document,
    void *lease,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_shadow_intent_lease_structural_write_consume(
    const void *document,
    void *lease,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);
int32_t typora_core_shadow_intent_lease_selection_status_consume(
    const void *document,
    void *lease,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_shadow_intent_lease_selection_write_consume(
    const void *document,
    void *lease,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);

/* Shadow-only exact insertion-position mapping primitives. They do not clamp hidden
 * delimiter boundaries and must be interpreted together with the projection epoch:
 * callers must discard mapping results if the epoch changes before consumption.
 */
int32_t typora_core_shadow_map_canonical_to_visual(const void *document, ptrdiff_t caret_offset, size_t canonical, size_t *out_visual);
int32_t typora_core_shadow_map_visual_to_canonical(const void *document, ptrdiff_t caret_offset, size_t visual, size_t *out_canonical);
int32_t typora_core_shadow_remap_canonical_selection(const void *document, ptrdiff_t caret_offset, size_t canonical_anchor, size_t canonical_active, size_t *out_visual_anchor, size_t *out_visual_active);

uint64_t typora_core_document_revision(const void *document);

/* Runtime projection controller skeleton. Legacy is the only production model.
 * Validation may accept an explicit-shadow target, but commit currently fails closed
 * with -115 because atomic storage/attribution/accessibility switching is not implemented.
 */
int32_t typora_core_document_projection_model(const void *document);
int32_t typora_core_document_projection_commit_validate(const void *document, int32_t target_model);
int32_t typora_core_document_projection_commit(void *document, int32_t target_model);

/* Shadow-only projection model epoch coherence token. Advancing the epoch models a
 * model-only projection switch; existing snapshot/intent leases become stale even when
 * document revision is unchanged. Production projection/editing behavior is unchanged.
 */
uint64_t typora_core_document_shadow_projection_epoch(const void *document);
uint64_t typora_core_document_shadow_projection_epoch_advance(void *document);

/* Shadow-only snapshot lease prototype. The returned opaque handle borrows the document,
 * records its revision/caret state, is host-process-only/non-persisted, not thread-safe,
 * and must be released exactly once before document destruction. Any document mutation
 * makes it stale; stale snapshot queries return CORE_SHADOW_ERROR_STALE_SNAPSHOT_VERSION.
 */
void *typora_core_shadow_snapshot_acquire(const void *document, intptr_t caret_offset);
void typora_core_shadow_snapshot_release(void *snapshot);
int32_t typora_core_shadow_snapshot_projection_span_count(const void *snapshot);
int32_t typora_core_shadow_snapshot_projection_write(
    const void *snapshot,
    CoreSyntaxSpan *out,
    size_t capacity
);
int32_t typora_core_shadow_snapshot_inline_construct_count(const void *snapshot);
int32_t typora_core_shadow_snapshot_inline_construct_write(
    const void *snapshot,
    CoreInlineConstruct *out,
    size_t capacity
);
int32_t typora_core_shadow_snapshot_segmented_range_count(const void *snapshot);
int32_t typora_core_shadow_snapshot_segmented_range_write(
    const void *snapshot,
    CoreSegmentedRange *out,
    size_t capacity
);
int32_t typora_core_shadow_snapshot_selection_status_v2(
    const void *snapshot,
    size_t visual_start,
    size_t visual_end
);
int32_t typora_core_shadow_snapshot_selection_write_v2(
    const void *snapshot,
    size_t visual_start,
    size_t visual_end,
    CoreSegmentedRange *out,
    size_t capacity
);

#ifdef __cplusplus
}
#endif

#endif
