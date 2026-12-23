// Calendar module definition (ADR 0004 §2.2, ADR 0017 §2.4, Issue #180).
// Lazily loaded via dynamic `import()` on first calendar card open.
import type { ModuleDefinition } from '../../shell/modules'
import { CalendarCard } from './CalendarCard'

export function calendarModuleDefinition(): ModuleDefinition {
  return {
    id: 'calendar',
    cardKinds: [
      {
        kind: 'calendar',
        category: 'tool',
        singleton: true,
        async create(ctx, input) {
          return new CalendarCard(ctx, input)
        },
      },
    ],
  }
}
