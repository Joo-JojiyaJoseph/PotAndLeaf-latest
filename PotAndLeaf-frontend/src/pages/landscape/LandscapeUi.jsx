import { classNames, formatCurrency } from '../../lib/format';
import { Card } from '../../components/ui';

/** One colour per kind of thing, used the same way on every landscape page. */
export const TONES = {
  green:  { card: 'from-white to-white border-line hover:border-[#8EA53F]', chip: 'bg-[#EAF2D3] text-[#647A24]', text: 'text-[#647A24]', solid: 'bg-[#647A24] text-white', bar: 'bg-[#8EA53F]', accent: 'border-l-[#8EA53F]' },
  blue:   { card: 'from-white to-white border-line hover:border-sky-700', chip: 'bg-sky-50 text-sky-800', text: 'text-sky-800', solid: 'bg-sky-800 text-white', bar: 'bg-sky-700', accent: 'border-l-sky-700' },
  amber:  { card: 'from-white to-white border-line hover:border-amber-600', chip: 'bg-amber-50 text-amber-700', text: 'text-amber-700', solid: 'bg-amber-600 text-white', bar: 'bg-amber-500', accent: 'border-l-amber-500' },
  violet: { card: 'from-white to-white border-line hover:border-indigo-600', chip: 'bg-indigo-50 text-indigo-700', text: 'text-indigo-700', solid: 'bg-indigo-600 text-white', bar: 'bg-indigo-500', accent: 'border-l-indigo-500' },
  rose:   { card: 'from-white to-white border-line hover:border-rose-600', chip: 'bg-rose-50 text-rose-700', text: 'text-rose-700', solid: 'bg-rose-600 text-white', bar: 'bg-rose-500', accent: 'border-l-rose-500' },
};

/** A figure tile: round icon, label, big number, soft wave along the bottom. */
export function Tile({ tone = 'green', icon: Icon, label, value, sub, className }) {
  const t = TONES[tone];
  return (
    <div className={classNames('relative min-w-0 overflow-hidden rounded-2xl border border-line bg-white p-4 shadow-sm', className)}>
      <svg aria-hidden viewBox="0 0 200 40" preserveAspectRatio="none" className={classNames('pointer-events-none absolute inset-x-0 bottom-0 h-8 w-full opacity-60', t.text)}>
        <path d="M0 28 C40 8 70 40 110 24 S170 12 200 22 V40 H0 Z" fill="currentColor" fillOpacity="0.10" />
      </svg>
      <div className="relative flex items-center gap-3">
        {Icon && <span className={classNames('flex size-12 shrink-0 items-center justify-center rounded-full', t.chip)}><Icon className="size-6" /></span>}
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-muted">{label}</div>
          <div className="tnum truncate text-xl font-semibold leading-tight text-ink">{value}</div>
        </div>
      </div>
      {sub && <div className="relative mt-2 text-xs text-muted">{sub}</div>}
    </div>
  );
}

/** Section title with a green bar, as on the list page. */
export function BarTitle({ children, count, right }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2.5 text-base font-semibold"><span className="h-5 w-1.5 rounded-full bg-[#647A24]" />{children}{count != null && <span className="text-sm font-medium text-muted">{count}</span>}</h2>
      {right}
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

/** A card with a tinted title strip: icon, title, hint and buttons on the right. */
export function Panel({ tone = 'green', icon: Icon, title, sub, right, flush, foot, className, children }) {
  const t = TONES[tone];
  return (
    <Card className={classNames('overflow-hidden', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-gradient-to-r from-[#F4F8E8] via-white to-white px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          {Icon && <span className={classNames('flex size-10 shrink-0 items-center justify-center rounded-full', t.chip)}><Icon className="size-5" /></span>}
          <div className="min-w-0"><div className="truncate text-sm font-semibold">{title}</div>{sub && <div className="text-xs text-muted">{sub}</div>}</div>
        </div>
        {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
      </div>
      <div className={flush ? '' : 'p-5'}>{children}</div>
      {foot && <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper/60 px-5 py-3">{foot}</div>}
    </Card>
  );
}

/** One line of a sum: label and amount. `bold` = sub-total, `hi` = the final figure. */
export function SumRow({ l, v, bold, hi }) {
  return (
    <tr className={classNames('border-b border-line/50 last:border-0', bold && 'bg-[#F4F8E8]', hi && 'bg-[#647A24] text-white')}>
      <td className={classNames('px-3 py-2', (bold || hi) && 'font-semibold')}>{l}</td>
      <td className={classNames('tnum px-3 py-2 text-right', (bold || hi) && 'font-semibold')}>{formatCurrency(v)}</td>
    </tr>
  );
}

/** Friendly empty state. */
export function Empty({ icon: Icon, title, children }) {
  return (
    <Card className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      {Icon && <span className="flex size-14 items-center justify-center rounded-full bg-[#EAF2D3] text-[#647A24]"><Icon className="size-7" /></span>}
      <div className="text-sm font-semibold">{title}</div>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
    </Card>
  );
}
