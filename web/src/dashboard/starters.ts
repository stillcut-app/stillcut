export const starters = [
  { id: 'valley', name: 'Browser walkthrough', detail: 'Safari frame · Two zooms', motion: true },
  { id: 'pulse', name: 'Product spotlight', detail: 'Dark window · Soft shadow', motion: false },
  { id: 'summit', name: 'Annotated guide', detail: 'Arrows · Numbered steps', motion: false },
  { id: 'focus', name: 'Click tutorial', detail: 'Cursor path · Click zoom', motion: true },
  { id: 'poster', name: 'Social card', detail: 'Square · Editable title', motion: false },
  { id: 'intro', name: 'Launch title', detail: 'Rising text · Slow zoom', motion: true },
] as const
export type Starter = (typeof starters)[number]['id']
export type Blank = { width: number; height: number; color: string }
export type StarterRequest = { id: Starter; source?: File } | { id: 'blank'; options: Blank }
