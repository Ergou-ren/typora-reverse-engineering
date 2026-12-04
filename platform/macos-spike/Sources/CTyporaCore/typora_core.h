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
 * - Serialization/edit functions return 1 on success or a nonpositive error. Projection write returns
 *   a nonnegative written count on success or a negative error. Error codes: 0 invalid argument;
 *   -1 invalid UTF-8; -2 invalid edit range; -3 non-boundary UTF-8 edit offset; -4 output capacity too small.
 */

typedef struct {
    uint8_t *ptr;
    size_t len;
    size_t capacity;
} CoreByteBuffer;

typedef struct {
    size_t start;
    size_t end;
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
