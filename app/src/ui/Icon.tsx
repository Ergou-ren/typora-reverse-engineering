// Unified React icon layer backed by `lucide-react` (ISC, Issue #68).
// All UI icons default to 16px, strokeWidth 1.75, and inherit token colors via
// `currentColor` so light and dark themes stay consistent automatically.
import {
  ArrowDown,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  ClipboardPaste,
  Columns2,
  Command,
  Copy,
  CopyPlus,
  Download,
  ExternalLink,
  EyeOff,
  FileDiff,
  FileSearch,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  GitBranch,
  GitPullRequest,
  GripVertical,
  House,
  Info,
  Keyboard,
  Link2,
  List,
  ListTodo,
  ListTree,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  Network,
  PanelLeft,
  PanelRight,
  PenTool,
  Pencil,
  Plus,
  RotateCw,
  Scissors,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Table,
  Terminal,
  TextSelect,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  Wand2,
  X,
  type LucideIcon,
} from 'lucide-react'

export const ICON_SIZE = 16
export const ICON_STROKE_WIDTH = 1.75

export interface IconProps {
  icon: LucideIcon
  size?: number
  strokeWidth?: number
  className?: string
}

export function Icon({
  icon: Glyph,
  size = ICON_SIZE,
  strokeWidth = ICON_STROKE_WIDTH,
  className,
}: IconProps) {
  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      className={className ? `wb-icon ${className}` : 'wb-icon'}
      aria-hidden="true"
    />
  )
}

export function CardKindIcon({
  kind,
  isSsh,
  size = 14,
  className,
}: {
  kind?: string
  isSsh?: boolean
  size?: number
  className?: string
}) {
  if (!kind || kind === 'markdown') {
    return <MarkdownBadgeIcon size={size} className={className} />
  }
  return (
    <Icon
      icon={
        kind === 'terminal'
          ? isSsh
            ? Server
            : Terminal
          : kind === 'drawing'
            ? PenTool
            : kind === 'table'
              ? Table
              : kind === 'mindmap'
                ? Network
                : kind === 'tasks'
                  ? ListTodo
                  : kind === 'calendar'
                    ? Calendar
                    : kind === 'git-diff'
                      ? GitBranch
                      : kind === 'pdf' || kind === 'epub'
                        ? BookOpen
                        : FileText
      }
      size={size}
      className={className}
    />
  )
}

/** Clean-room M2 (M↓ badge) Markdown document icon styled via CSS tokens. */
export function MarkdownBadgeIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `wb-icon wb-md-badge-icon ${className}` : 'wb-icon wb-md-badge-icon'}
      aria-hidden="true"
    >
      <rect
        x="2.8"
        y="4.5"
        width="18.4"
        height="15"
        rx="3.2"
        strokeWidth="1.8"
        className="wb-md-badge-rect"
      />
      <path d="M6.8 14.9V9.2l2.7 3.1 2.7-3.1v5.7" strokeWidth="1.85" />
      <path d="M16.6 9.2v5.5" strokeWidth="1.85" />
      <path d="M14.7 13l1.9 1.9 1.9-1.9" strokeWidth="1.85" />
    </svg>
  )
}

/** Approved Plan B native Arch-A wireframe badge for the Antigravity CLI rail entry (ADR 0025, Issue #332). */
export function AntigravityBadgeIcon({
  size = ICON_SIZE,
  strokeWidth = ICON_STROKE_WIDTH,
  className,
}: {
  size?: number
  strokeWidth?: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `wb-icon wb-agy-badge-icon ${className}` : 'wb-icon wb-agy-badge-icon'}
      aria-hidden="true"
    >
      <path d="M4.6 19.6 C7.5 13.0 9.8 4.2 12 4.2 C14.2 4.2 16.5 13.0 19.4 19.6 C16.7 16.4 14.4 15.0 12 15.0 C9.6 15.0 7.3 16.4 4.6 19.6 Z" />
    </svg>
  )
}

export {
  ArrowDown,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  ClipboardPaste,
  Columns2,
  Command,
  Copy,
  CopyPlus,
  Download,
  ExternalLink,
  EyeOff,
  FileDiff,
  FileSearch,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  GitBranch,
  GitPullRequest,
  GripVertical,
  House,
  Info,
  Keyboard,
  Link2,
  List,
  ListTodo,
  ListTree,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  Network,
  PanelLeft,
  PanelRight,
  PenTool,
  Pencil,
  Plus,
  RotateCw,
  Scissors,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Table,
  Terminal,
  TextSelect,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  Wand2,
  X,
}
