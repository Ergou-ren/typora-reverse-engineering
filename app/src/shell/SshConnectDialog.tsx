// Unified in-app "New SSH Connection…" / "Edit SSH Bookmark" modal (ADR 0018 §2.2, Issue #195).
// Strictly password-free: never asks for or stores passwords or private keys.
// Follows macOS button order (Cancel left, primary Connect/Save right) and ADR 0002
// keyboard handling (Escape via `createSshDialogKeyInterceptor`, zero window listeners).
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { t, type Key } from '../i18n'
import type { Platform, SshTargetInput } from '../platform/types'
import {
  formatSshSessionTarget,
  parseSshQuickTarget,
  validateSshLabelInput,
  validateSshPortInput,
  validateSshUserInput,
  type SshValidationErrorCode,
} from '../modules/terminal/sshTarget'
import { Icon, Server } from '../ui/Icon'
import { closeSshDialog, getUi, subscribeUi, type SshDialogState } from './uiStore'
import { upsertSshBookmark } from './sshHostsStore'

export interface SshConnectDialogProps {
  platform: Platform
  onConnect: (target: SshTargetInput) => void
  onSaved?: (name: string) => void
}

function errorKeyFor(field: 'host' | 'user' | 'port' | 'label', code: SshValidationErrorCode): Key {
  if (field === 'port' || code === 'invalidPort') return 'ssh.err.invalidPort'
  if (code === 'empty') return 'ssh.err.hostEmpty'
  if (code === 'leadingDash') {
    return field === 'user' ? 'ssh.err.userLeadingDash' : 'ssh.err.hostLeadingDash'
  }
  if (code === 'tooLong') return 'ssh.err.tooLong'
  return field === 'user' ? 'ssh.err.userInvalid' : 'ssh.err.hostInvalid'
}

interface FormResult {
  host: string
  user?: string
  port?: number
  name?: string
}

function validateForm(fields: {
  hostRaw: string
  userRaw: string
  portRaw: string
  nameRaw: string
}): { ok: true; data: FormResult } | { ok: false; message: string } {
  const parsed = parseSshQuickTarget(fields.hostRaw)
  if (!parsed.ok) {
    return { ok: false, message: t(errorKeyFor(parsed.field, parsed.error)) }
  }

  const userRes = validateSshUserInput(fields.userRaw)
  if (!userRes.ok) {
    return { ok: false, message: t(errorKeyFor('user', userRes.error)) }
  }

  const portRes = validateSshPortInput(fields.portRaw)
  if (!portRes.ok) {
    return { ok: false, message: t(errorKeyFor('port', portRes.error)) }
  }

  const nameRes = validateSshLabelInput(fields.nameRaw)
  if (!nameRes.ok) {
    return { ok: false, message: t(errorKeyFor('label', nameRes.error)) }
  }

  const user = userRes.value ?? parsed.target.user
  const port = portRes.value ?? parsed.target.port

  return {
    ok: true,
    data: {
      host: parsed.target.host,
      ...(user !== undefined ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(nameRes.value !== undefined ? { name: nameRes.value } : {}),
    },
  }
}

export function SshConnectDialog(props: SshConnectDialogProps) {
  const dialog = useSyncExternalStore(subscribeUi, () => getUi().sshDialog)
  if (!dialog) return null
  return (
    <SshConnectDialogBody
      key={dialog.id}
      dialog={dialog}
      platform={props.platform}
      onConnect={props.onConnect}
      onSaved={props.onSaved}
    />
  )
}

function SshConnectDialogBody(props: {
  dialog: SshDialogState
  platform: Platform
  onConnect: (target: SshTargetInput) => void
  onSaved?: (name: string) => void
}) {
  const { dialog, platform, onConnect, onSaved } = props
  const isEdit = dialog.mode === 'edit' && Boolean(dialog.bookmark)
  const [hostRaw, setHostRaw] = useState(dialog.bookmark?.host ?? '')
  const [userRaw, setUserRaw] = useState(dialog.bookmark?.user ?? '')
  const [portRaw, setPortRaw] = useState(
    dialog.bookmark?.port != null ? String(dialog.bookmark.port) : '',
  )
  const [nameRaw, setNameRaw] = useState(dialog.bookmark?.name ?? '')
  const [saveBookmark, setSaveBookmark] = useState(isEdit)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const hostInputRef = useRef<HTMLInputElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null
    hostInputRef.current?.focus()
    return () => {
      const prev = returnFocusRef.current
      returnFocusRef.current = null
      const active = document.activeElement
      if (prev && prev.isConnected && (!active || active === document.body)) {
        prev.focus()
      }
    }
  }, [])

  const onHostBlur = () => {
    // Auto-split quick `user@host:port` input into dedicated fields when they are empty.
    const parsed = parseSshQuickTarget(hostRaw)
    if (!parsed.ok) return
    if (
      (parsed.target.user && !userRaw.trim()) ||
      (parsed.target.port !== undefined && !portRaw.trim())
    ) {
      setHostRaw(parsed.target.host)
      if (parsed.target.user && !userRaw.trim()) setUserRaw(parsed.target.user)
      if (parsed.target.port !== undefined && !portRaw.trim()) {
        setPortRaw(String(parsed.target.port))
      }
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const checked = validateForm({ hostRaw, userRaw, portRaw, nameRaw })
    if (!checked.ok) {
      setError(checked.message)
      return
    }
    setError(null)

    const { host, user, port, name } = checked.data
    const directTarget: SshTargetInput = {
      kind: 'direct',
      host,
      ...(user !== undefined ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(name !== undefined ? { label: name } : {}),
    }

    if (isEdit || saveBookmark) {
      setBusy(true)
      try {
        const bookmarkName = name ?? formatSshSessionTarget(directTarget)
        await upsertSshBookmark(platform, {
          ...(isEdit && dialog.bookmark ? { id: dialog.bookmark.id } : {}),
          name: bookmarkName,
          host,
          user: user ?? null,
          port: port ?? null,
        })
        onSaved?.(bookmarkName)
      } catch (err) {
        setBusy(false)
        setError(err instanceof Error ? err.message : String(err))
        return
      }
      setBusy(false)
    }

    closeSshDialog()
    if (!isEdit) {
      onConnect(directTarget)
    }
  }

  const titleId = `wb-ssh-dialog-title-${dialog.id}`
  const descId = `wb-ssh-dialog-desc-${dialog.id}`

  return (
    <div
      className="wb-dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSshDialog()
      }}
    >
      <div
        className="wb-dialog wb-dialog-default wb-ssh-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-dialog="ssh-connect"
      >
        <div className="wb-dialog-header">
          <span className="wb-dialog-icon wb-dialog-icon-default" aria-hidden="true">
            <Icon icon={Server} size={18} />
          </span>
          <div className="wb-dialog-body">
            <h2 id={titleId} className="wb-dialog-title">
              {isEdit ? t('ssh.dialog.editTitle') : t('ssh.dialog.title')}
            </h2>
            <p id={descId} className="wb-dialog-message">
              {t('ssh.dialog.desc')}
            </p>
          </div>
        </div>

        <form className="wb-ssh-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <label className="wb-ssh-field">
            <span className="wb-ssh-label">{t('ssh.dialog.hostLabel')}</span>
            <input
              ref={hostInputRef}
              type="text"
              className="wb-ssh-input"
              name="host"
              placeholder={t('ssh.dialog.hostPlaceholder')}
              value={hostRaw}
              onChange={(e) => {
                setHostRaw(e.target.value)
                if (error) setError(null)
              }}
              onBlur={onHostBlur}
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className="wb-ssh-field-row">
            <label className="wb-ssh-field wb-ssh-field-grow">
              <span className="wb-ssh-label">{t('ssh.dialog.userLabel')}</span>
              <input
                type="text"
                className="wb-ssh-input"
                name="user"
                placeholder={t('ssh.dialog.userPlaceholder')}
                value={userRaw}
                onChange={(e) => {
                  setUserRaw(e.target.value)
                  if (error) setError(null)
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            <label className="wb-ssh-field wb-ssh-field-port">
              <span className="wb-ssh-label">{t('ssh.dialog.portLabel')}</span>
              <input
                type="text"
                inputMode="numeric"
                className="wb-ssh-input"
                name="port"
                placeholder="22"
                value={portRaw}
                onChange={(e) => {
                  setPortRaw(e.target.value)
                  if (error) setError(null)
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>

          <label className="wb-ssh-field">
            <span className="wb-ssh-label">{t('ssh.dialog.nameLabel')}</span>
            <input
              type="text"
              className="wb-ssh-input"
              name="name"
              placeholder={t('ssh.dialog.namePlaceholder')}
              value={nameRaw}
              onChange={(e) => {
                setNameRaw(e.target.value)
                if (error) setError(null)
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          {!isEdit && (
            <label className="wb-ssh-checkbox-row">
              <input
                type="checkbox"
                checked={saveBookmark}
                onChange={(e) => setSaveBookmark(e.target.checked)}
              />
              <span>{t('ssh.dialog.saveBookmark')}</span>
            </label>
          )}

          {error && (
            <div className="wb-ssh-error" role="alert">
              {error}
            </div>
          )}

          <div className="wb-dialog-actions">
            <button
              type="button"
              className="wb-btn"
              data-ssh-action="cancel"
              onClick={() => closeSshDialog()}
            >
              {t('dialog.cancel')}
            </button>
            <button
              type="submit"
              className="wb-btn wb-btn-primary"
              data-ssh-action="submit"
              disabled={busy}
            >
              {isEdit ? t('ssh.dialog.saveAction') : t('ssh.dialog.connectAction')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
