// Platform-backed clipboard path helper for file tree & workspace footer (Issue #305).
import { t } from '../i18n'
import { platform } from '../platform'
import { notify } from './uiStore'

/** Writes a path string through the platform abstraction and shows a toast. */
export async function copyPathToClipboard(
  text: string,
  kind: 'absolute' | 'relative' = 'absolute',
): Promise<boolean> {
  let ok = false
  try {
    ok = await platform.writeClipboardText(text)
  } catch {
    ok = false
  }
  if (ok) {
    notify(
      'info',
      kind === 'relative' ? t('fileTree.copiedRelativePath') : t('fileTree.copiedPath'),
    )
  } else {
    notify('error', t('fileTree.copyPathFailed'))
  }
  return ok
}
