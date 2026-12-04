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
 */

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

#ifdef __cplusplus
}
#endif

#endif
