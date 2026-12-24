// Unified React icon layer backed by `lucide-react` (ISC, Issue #68).
// All UI icons default to 16px, strokeWidth 1.75, and inherit token colors via
// `currentColor` so light and dark themes stay consistent automatically.
import {
  ArrowRightToLine,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  House,
  Info,
  Link2,
  ListTodo,
  ListTree,
  MessageSquare,
  Network,
  PenTool,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Server,
  Table,
  Terminal,
  Trash2,
  TriangleAlert,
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
                    : kind === 'pdf' || kind === 'epub'
                      ? BookOpen
                      : FileText
      }
      size={size}
      className={className}
    />
  )
}

export {
  ArrowRightToLine,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  House,
  Info,
  Link2,
  ListTodo,
  ListTree,
  MessageSquare,
  Network,
  PenTool,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Server,
  Table,
  Terminal,
  Trash2,
  TriangleAlert,
  X,
}
