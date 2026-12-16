import { classNames } from '../../lib/format';

/** One colour per kind of thing, used the same way on every landscape page. */
export const TONES = {
  green:  { card: 'from-emerald-50 to-white border-emerald-200 hover:border-emerald-400', chip: 'bg-emerald-100 text-emerald-700', text: 'text-emerald-700', solid: 'bg-emerald-600 text-white', band: 'from-emerald-600 to-leaf' },
  blue:   { card: 'from-sky-50 to-white border-sky-200 hover:border-sky-400', chip: 'bg-sky-100 text-sky-700', text: 'text-sky-700', solid: 'bg-sky-600 text-white', band: 'from-sky-600 to-sky-400' },
  amber:  { card: 'from-amber-50 to-white border-amber-200 hover:border-amber-400', chip: 'bg-amber-100 text-amber-700', text: 'text-amber-700', solid: 'bg-amber-500 text-white', band: 'from-amber-500 to-amber-300' },
  violet: { card: 'from-violet-50 to-white border-violet-200 hover:border-violet-400', chip: 'bg-violet-100 text-violet-700', text: 'text-violet-700', solid: 'bg-violet-600 text-white', band: 'from-violet-600 to-violet-400' },
  rose:   { card: 'from-rose-50 to-white border-rose-200 hover:border-rose-400', chip: 'bg-rose-100 text-rose-700', text: 'text-rose-700', solid: 'bg-rose-500 text-white', band: 'from-rose-500 to-rose-300' },
};

/** A coloured figure tile: icon, label, big number. */
export function Tile({ tone = 'green', icon: Icon, label, value, sub, className }) {
  const t = TONES[tone];
  return (
    <div className={classNames('min-w-0 rounded-2xl border bg-gradient-to-br p-4 shadow-sm', t.card, className)}>
      <div className="flex items-center gap-3">
        {Icon && <span className={classNames('flex size-10 shrink-0 items-center justify-center rounded-xl', t.chip)}><Icon className="size-5" /></span>}
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-muted">{label}</div>
          <div className="tnum truncate text-xl font-semibold leading-tight text-ink">{value}</div>
        </div>
      </div>
      {sub && <div className="mt-2 text-xs text-muted">{sub}</div>}
    </div>
  );
}

/** A heading for a block of a page, with a coloured icon. */
export function SectionHead({ tone = 'green', icon: Icon, title, sub, children }) {
  const t = TONES[tone];
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        {Icon && <span className={classNames('flex size-9 items-center justify-center rounded-xl', t.chip)}><Icon className="size-5" /></span>}
        <div><div className="text-base font-semibold">{title}</div>{sub && <div className="text-xs text-muted">{sub}</div>}</div>
      </div>
      {children}
    </div>
  );
}
