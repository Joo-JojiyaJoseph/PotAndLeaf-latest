import { formatArea } from './area';
// Printable landscape documents (estimate, work order, consolidated report) — opens the browser print dialog.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => '₹' + Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dt = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

const CSS = `
  *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#1a1a1a;margin:0;padding:24px}
  h1{font-size:20px;margin:0;color:#2f5233;letter-spacing:1px} h2{font-size:13px;margin:16px 0 6px;color:#2f5233}
  .top{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #2f5233;padding-bottom:10px;margin-bottom:12px}
  .co{font-size:16px;font-weight:bold;color:#2f5233} .muted{color:#666;font-size:11px;line-height:1.5}
  table{width:100%;border-collapse:collapse;margin-top:6px} th,td{padding:6px 7px;border-bottom:1px solid #e5e5e5;text-align:left;vertical-align:top}
  th{background:#f4f7f4;font-size:10px;text-transform:uppercase;color:#555} .r{text-align:right} .tot td{border:0;padding:3px 7px}
  .grand td{font-size:14px;font-weight:bold;border-top:2px solid #2f5233} .box{border:1px solid #ddd;border-radius:6px;padding:10px;margin-top:8px}
  .sign{display:flex;gap:40px;margin-top:60px} .sign div{flex:1;border-top:1px solid #333;padding-top:6px;text-align:center;font-size:11px}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px} .terms{white-space:pre-line;font-size:11px;line-height:1.6}
  @media print{body{padding:10px}}`;

function header(co, title, lines) {
  return `<div class="top"><div><div class="co">${esc(co.legal_name || co.name)}</div><div class="muted">${co.gst_number ? `GSTIN: ${esc(co.gst_number)}<br>` : ''}${esc(co.address || '')}${co.phone ? `<br>Ph: ${esc(co.phone)}` : ''}</div></div>
  <div style="text-align:right"><h1>${esc(title)}</h1><div class="muted">${lines.map(esc).join('<br>')}</div></div></div>`;
}

function open(html) {
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) return;
  w.document.open();
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>${CSS}</style></head><body>${html}<script>window.onload=function(){setTimeout(function(){window.print();},300)}</script></body></html>`);
  w.document.close();
}

const client = (p) => `<div class="grid2"><div class="box"><div class="muted">CLIENT</div><b>${esc(p.customer_name || '—')}</b><div class="muted">${esc(p.customer_phone || '')}</div></div>
  <div class="box"><div class="muted">WORK / SITE</div><b>${esc(p.title)}</b> · ${esc(p.service)}<div class="muted">${esc(p.site_address || '')}${p.site_area_sqft ? ` · ${formatArea(p.site_area_sqft)}` : ''}</div></div></div>`;

function sums(e) {
  const rows = [];
  if (e.area_sqft && e.rate_per_sqft) rows.push([`Work charge — ${formatArea(e.area_sqft)} × ${money(e.rate_per_sqft)} per sq ft`, e.area_sqft * e.rate_per_sqft]);
  const lines = (e.items ?? []).map((i) => `<tr><td>${esc(i.name)} <span class="muted">(${esc(i.kind)})</span></td><td class="r">${i.qty}${i.unit ? ` ${esc(i.unit)}` : ''}</td><td class="r">${money(i.rate)}</td><td class="r">${money(i.amount)}</td></tr>`).join('');
  const extra = [['Planting cost', e.planting_cost], ['Service charge', e.service_charge], ...((e.extra_charges ?? []).length ? e.extra_charges.map((x) => [x.label, x.amount]) : [['Other charges', e.other_charge]])].filter(([, v]) => Number(v) > 0);
  return `<table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>
    ${rows.map(([l, v]) => `<tr><td>${esc(l)}</td><td></td><td></td><td class="r">${money(v)}</td></tr>`).join('')}${lines}
    ${extra.map(([l, v]) => `<tr><td>${esc(l)}</td><td></td><td></td><td class="r">${money(v)}</td></tr>`).join('')}</tbody></table>
  <table class="tot" style="width:300px;margin-left:auto"><tr><td>Subtotal</td><td class="r">${money(e.subtotal)}</td></tr>
    ${e.gst_amount > 0 ? `<tr><td>GST ${e.gst_percent}%</td><td class="r">${money(e.gst_amount)}</td></tr>` : ''}
    ${e.discount > 0 ? `<tr><td>Discount</td><td class="r">−${money(e.discount)}</td></tr>` : ''}
    <tr class="grand"><td>Total</td><td class="r">${money(e.total)}</td></tr></table>`;
}

export function printLandscapeEstimate({ company, project, estimate: e }) {
  open(`${header(company, 'ESTIMATE', [`No. ${e.estimate_no}`, `Date ${dt(e.created_at)}`, e.valid_until ? `Valid until ${dt(e.valid_until)}` : ''].filter(Boolean))}
  ${client(project)}${sums(e)}
  ${e.notes ? `<h2>Notes</h2><div class="terms">${esc(e.notes)}</div>` : ''}
  ${e.terms ? `<h2>Terms &amp; conditions</h2><div class="terms">${esc(e.terms)}</div>` : ''}
  <p class="muted" style="margin-top:16px">This is an estimate, not a tax invoice. Final amount follows any change in area, plants or scope agreed with you.</p>`);
}

export function printLandscapeWorkOrder({ company, project, estimate: e }) {
  open(`${header(company, 'WORK ORDER', [`No. ${project.work_order_no}`, `Date ${dt(project.work_order_date)}`, `Estimate ${e?.estimate_no ?? ''}`])}
  ${client(project)}
  ${e ? sums(e) : ''}
  <div class="grid2" style="margin-top:10px"><div class="box">Advance received: <b>${money(project.advance_received)}</b></div><div class="box">Balance on completion: <b>${money((e?.total ?? project.quoted_amount) - project.advance_received)}</b></div></div>
  <div class="box">Work starts: <b>${dt(project.start_date) || 'to be agreed'}</b> · Expected end: <b>${dt(project.end_date) || 'to be agreed'}</b></div>
  <h2>Terms &amp; conditions</h2><div class="terms">${esc(project.work_order_terms || '')}</div>
  <div class="sign"><div>Client signature &amp; date<br><span class="muted">${esc(project.customer_name || '')}</span></div><div>For ${esc(company.name)}<br><span class="muted">Authorised signatory</span></div></div>`);
}

export function printLandscapeReport({ company, project, estimate: e, report: r, entries, commissions }) {
  const days = (r.days ?? []).map((d) => `<tr><td>${dt(d.date)}</td><td class="r">${money(d.labour)}</td><td class="r">${money(d.expense)}</td><td class="r">${money(d.total)}</td><td class="r">${money(d.running)}</td></tr>`).join('');
  const detail = (entries ?? []).map((x) => `<tr><td>${dt(x.work_date)}</td><td>${x.type === 'labour' ? 'Labour' : `Expense${x.category ? ` · ${esc(x.category)}` : ''}`}</td><td>${esc(x.name)}</td><td class="r">${x.type === 'labour' ? `${x.qty} × ${money(x.rate)}` : ''}</td><td class="r">${money(x.amount)}</td></tr>`).join('');
  const cats = Object.entries(r.expense_by_category ?? {}).map(([k, v]) => `<tr><td>Expenses — ${esc(k)}</td><td class="r">${money(v)}</td></tr>`).join('');
  const com = (commissions ?? []).map((c) => `<tr><td>${esc(c.staff_name)} <span class="muted">(${esc(c.role)})</span></td><td class="r">${money(c.amount)}</td></tr>`).join('');
  open(`${header(company, 'PROJECT REPORT', [project.project_no, project.title, project.completed_at ? `Completed ${dt(project.completed_at)}` : `Status ${project.status}`])}
  ${client(project)}
  <h2>Estimate vs actual</h2>
  <table class="tot"><tr><td>Estimate ${esc(e?.estimate_no ?? '')} — total agreed</td><td class="r">${money(r.contract_value)}</td></tr>
  <tr><td>Less GST collected</td><td class="r">−${money(r.estimate_gst)}</td></tr>
  <tr><td><b>Net revenue</b></td><td class="r"><b>${money(r.net_revenue)}</b></td></tr>
  <tr><td>Labour (actual)</td><td class="r">−${money(r.labour)}</td></tr>${cats.replace(/class="r"/g, 'class="r"')}
  <tr><td>Total actual cost</td><td class="r">−${money(r.actual_cost)}</td></tr>
  <tr class="grand"><td>Profit${r.margin_percent != null ? ` (${r.margin_percent}%)` : ''}</td><td class="r">${money(r.profit)}</td></tr>
  ${r.commission > 0 ? `${com}<tr><td>Commission total</td><td class="r">−${money(r.commission)}</td></tr><tr class="grand"><td>Profit after commission</td><td class="r">${money(r.profit_after_commission)}</td></tr>` : ''}</table>
  <h2>Day-wise cost</h2><table><thead><tr><th>Date</th><th class="r">Labour</th><th class="r">Expenses</th><th class="r">Day total</th><th class="r">Running</th></tr></thead><tbody>${days || '<tr><td colspan="5">No entries.</td></tr>'}</tbody></table>
  <h2>All entries</h2><table><thead><tr><th>Date</th><th>Type</th><th>Details</th><th class="r">Workers × wage</th><th class="r">Amount</th></tr></thead><tbody>${detail}</tbody></table>
  <p class="muted" style="margin-top:14px">Internal report — not for the client.</p>`);
}

// ── Daily Work Statement — same layout as the paper sheet (3 sites across) ──
const DAILY_CSS = `
  .ds{border:2px solid #000;margin-bottom:14px;page-break-inside:avoid} .ds h3{margin:0;padding:4px;text-align:center;font-size:13px;border-bottom:2px solid #000}
  .cols{display:grid;grid-template-columns:repeat(3,1fr)} .col{border-right:2px solid #000;padding:4px 6px;min-height:430px} .col:last-child{border-right:0}
  .f{font-size:11px;margin:3px 0;border-bottom:1px dotted #777;min-height:15px} .f b{font-size:10px}
  .ds table{margin:3px 0 6px;border:1px solid #000} .ds th,.ds td{border:1px solid #000;padding:2px 4px;font-size:11px;height:17px}
  .ds th{background:#fff;color:#000;text-transform:none;font-size:10px} .sec{font-weight:bold;font-size:10px;margin-top:6px}
  .bot{display:grid;grid-template-columns:1fr 1fr 1fr;border-top:2px solid #000}.bot>div{border-right:2px solid #000;padding:4px}.bot>div:last-child{border-right:0}`;

function siteCol(s, blank) {
  const rows = (arr, n) => { const a = (arr ?? []).slice(0, n); while (a.length < n) a.push({ name: '', amount: '' }); return a; };
  const tr = (r) => `<tr><td>${esc(r.name)}</td><td class="r" style="width:30%">${r.amount !== '' && r.amount != null && Number(r.amount) !== 0 ? Number(r.amount).toLocaleString('en-IN') : ''}</td></tr>`;
  const w = blank ? ['', '', ''] : [...(s.workers ?? []), '', '', ''].slice(0, Math.max(3, (s.workers ?? []).length));
  return `<div class="col">
    <div class="f"><b>PARTY NAME:</b> ${esc(s.party_name)}</div><div class="f"><b>WORK TYPE:</b> ${esc(s.work_type)}</div>
    <div class="f"><b>SQFT:</b> ${s.sqft ?? ''}</div><div class="f"><b>WORKERS:</b> ${esc(w[0] ?? '')}</div>${w.slice(1).map((x) => `<div class="f">${esc(x)}</div>`).join('')}
    <div class="f"><b>LABOUR (WAGES):</b> ${blank || !s.workers_total ? '' : money(s.workers_total)}</div>
    <div class="sec">CASH PAYMENT FOR THIS WORK</div><table>${rows(s.payments, 8).map(tr).join('')}<tr><th>TOTAL</th><th class="r">${blank ? '' : money(s.payments_total)}</th></tr></table>
    <div class="sec">MATERIALS USED FOR THIS WORK</div><table>${rows(s.materials, 4).map(tr).join('')}</table>
    <table><tr><th>WORK STATUS</th><td>${esc(s.work_status)}</td></tr><tr><th>BILL AMOUNT</th><td class="r">${blank || !s.bill_amount ? '' : money(s.bill_amount)}</td></tr>
    <tr><th>CASH RECEIVED</th><td class="r">${blank || !s.cash_received ? '' : money(s.cash_received)}</td></tr><tr><th>BALANCE</th><td class="r">${blank || (!s.bill_amount && !s.cash_received) ? '' : money(s.balance)}</td></tr></table></div>`;
}

export function printDailyStatement({ company, location, statement: st, blank = false }) {
  const sites = blank ? [{}, {}, {}] : st.sites ?? [];
  const pages = [];
  for (let i = 0; i < Math.max(1, sites.length); i += 3) {
    const chunk = sites.slice(i, i + 3);
    while (chunk.length < 3) chunk.push({});
    pages.push(chunk);
  }
  const rows = (arr, n) => { const a = (arr ?? []).slice(0, n); while (a.length < n) a.push({ name: '', amount: '' }); return a.map((r) => `<tr><td>${esc(r.name)}</td><td class="r" style="width:35%">${r.amount ? Number(r.amount).toLocaleString('en-IN') : ''}</td></tr>`).join(''); };
  const summary = (label, v) => `<tr><th style="text-align:left">${label}</th><td class="r">${blank || v == null ? '' : money(v)}</td></tr>`;
  const body = pages.map((chunk, pi) => `<div class="ds"><h3>DAILY WORK STATEMENT — LANDSCAPE <span style="float:right;font-weight:normal;font-size:11px;margin-right:6px">DATE: ${blank ? '' : dt(st.date)} ${esc(location ?? '')}</span></h3>
    <div class="cols">${chunk.map((s) => siteCol(s, blank)).join('')}</div>
    ${pi === pages.length - 1 ? `<div class="bot"><div><div class="sec">OTHER RECEIPTS</div><table>${rows(blank ? [] : st.other_receipts, 4)}</table></div>
      <div><div class="sec">OTHER PAYMENTS</div><table>${rows(blank ? [] : st.other_payments, 4)}</table></div>
      <div><div class="sec">SUMMARY</div><table>${summary('OP BALANCE', st?.opening_balance)}${summary('TOT. CASH RECEIPT', st?.total_receipts)}${summary('TOT. CASH PAYMENTS', st?.total_payments)}${summary('CL. CASH BALANCE', st?.closing_balance)}</table></div></div>` : ''}</div>`).join('');
  const w = window.open('', '_blank', 'width=1000,height=1000');
  if (!w) return;
  w.document.open();
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Daily work statement</title><style>${CSS}${DAILY_CSS}@page{size:A4;margin:8mm}</style></head><body style="padding:6px">${esc(company?.name) ? '' : ''}${body}<script>window.onload=function(){setTimeout(function(){window.print();},300)}</script></body></html>`);
  w.document.close();
}

// ── Final bill for the customer: the agreed work, every change, extra amount, discount, plants taken back ──
export function printLandscapeFinalBill({ company, project, estimate: e, report: r, changes, payments }) {
  const ch = (changes ?? []).slice().reverse().map((c) => `<tr><td>${dt(c.at)}</td><td>${esc(c.item_name || c.kind)}${c.old_value || c.new_value ? ` <span class="muted">(${esc(c.old_value || '—')} → ${esc(c.new_value || '—')})</span>` : ''}</td><td class="r">${c.price_effect >= 0 ? '' : '−'}${money(Math.abs(c.price_effect))}</td></tr>`).join('');
  const pay = (payments ?? []).filter((x) => x.status === 'received').map((x) => `<tr><td>${dt(x.paid_on)}</td><td>Received (${esc(x.mode)})</td><td class="r">${money(x.amount)}</td></tr>`).join('');
  const line = (label, v, sign = '') => (Number(v) > 0 ? `<tr><td>${label}</td><td class="r">${sign}${money(v)}</td></tr>` : '');
  open(`${header(company, 'FINAL BILL', [project.project_no, project.title, project.completed_at ? `Completed ${dt(project.completed_at)}` : `Status ${project.status}`])}
  ${client(project)}
  <table class="tot" style="width:100%"><tr><td>Work as agreed — ${esc(e?.estimate_no ?? '')}</td><td class="r">${money(r.original_value ?? r.contract_value)}</td></tr>
  ${ch ? `<tr><td colspan="2"><b>Changes made during the work</b><table style="margin-top:4px"><tbody>${ch}</tbody></table></td></tr>` : ''}
  ${(project.bill_lines ?? []).length ? project.bill_lines.map((l) => line(esc(l.label), l.amount, l.kind === 'less' ? '−' : '+')).join('') : `${line(`Extra amount${project.extra_note ? ` — ${esc(project.extra_note)}` : ''}`, r.extra_amount, '+')}
  ${line('Discount', r.final_discount, '−')}`}${line('Plants returned', r.returns_value, '−')}
  <tr class="grand"><td>Total</td><td class="r">${money(r.contract_value)}</td></tr>
  ${pay ? `<tr><td colspan="2"><b>Payments received</b><table style="margin-top:4px"><tbody>${pay}</tbody></table></td></tr>` : ''}
  <tr><td>Received so far</td><td class="r">${money(r.advance_received)}</td></tr>
  <tr class="grand"><td>Balance to pay</td><td class="r">${money(r.balance_due)}</td></tr></table>
  <p class="muted" style="margin-top:16px">Thank you for choosing ${esc(company.name)}.</p>`);
}

// ── Voucher for plants sent to a project (delivery issue) or taken back (return voucher) ──
export function printPlantVoucher({ company, project, movement: m }) {
  const isReturn = m.type === 'return';
  open(`${header(company, isReturn ? 'PLANT RETURN VOUCHER' : 'PLANT DELIVERY ISSUE', [`No. ${m.movement_no}`, `Date ${dt(m.moved_on)}`, project.project_no])}
  ${client(project)}
  <table><thead><tr><th>Plant</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Value</th></tr></thead><tbody>
  <tr><td>${esc(m.product_name)}</td><td class="r">${m.qty}</td><td class="r">${money(m.bill_rate)}</td><td class="r">${money(m.amount)}</td></tr></tbody></table>
  <div class="grid2" style="margin-top:10px"><div class="box">${isReturn ? 'Returned to branch' : 'Taken from branch'}: <b>${esc(m.branch || '—')}</b></div>
  <div class="box">Status: <b>${esc(m.status === 'done' ? (isReturn ? 'Approved' : 'Issued') : m.status)}</b>${m.approved_by ? ` · by ${esc(m.approved_by)}` : ''}</div></div>
  ${m.note ? `<div class="box">${esc(m.note)}</div>` : ''}
  <p class="muted" style="margin-top:10px">${isReturn ? 'The value of the returned plants is deducted from what the customer owes on this project.' : 'No bill is made at issue. The plants are charged to the project.'}</p>
  <div class="sign"><div>Received by<br><span class="muted">${esc(project.customer_name || '')}</span></div><div>For ${esc(company.name)}<br><span class="muted">Authorised signatory</span></div></div>`);
}

/** Slip for cash handed from one branch's cash book to another (for example landscaping → main office). */
export function printCashHandoverSlip({ company, transfer: t }) {
  const words = (t.narration ?? '').replace(/^Cash transfer:[^·]*·?\s*/, '');
  open(`${header(company, 'CASH HANDOVER SLIP', [`No. ${t.voucher_no ?? ''}`, `Date ${dt(t.date)}`])}
  <div class="grid2"><div class="box"><div class="muted">CASH GIVEN BY (FROM)</div><b style="font-size:15px">${esc(t.from || '—')}</b></div>
  <div class="box"><div class="muted">CASH RECEIVED AT (TO)</div><b style="font-size:15px">${esc(t.to || '—')}</b></div></div>
  <table><thead><tr><th>Details</th><th class="r">Amount</th></tr></thead><tbody>
  <tr><td>Cash handed over from <b>${esc(t.from || '')}</b> to <b>${esc(t.to || '')}</b>${words ? `<div class="muted">${esc(words)}</div>` : ''}</td><td class="r"><b>${money(t.amount)}</b></td></tr></tbody></table>
  ${t.status === 'cancelled' || t.status === 'rejected' ? `<div class="box" style="color:#b00020"><b>This transfer is ${t.status === 'rejected' ? 'refused' : 'cancelled'}. Do not accept this slip.</b></div>` : ''}
  ${t.status === 'pending' ? '<div class="box" style="color:#8a6100"><b>Waiting for the receiving branch to accept. The cash enters its cash book only after it accepts.</b></div>' : ''}
  <p class="muted" style="margin-top:10px">The amount is taken out of the ${esc(t.from || 'sending')} cash book and added to the ${esc(t.to || 'receiving')} cash book.</p>
  <div class="sign"><div>Handed over by<br><span class="muted">${esc(t.from || '')}</span></div><div>Received by<br><span class="muted">${esc(t.to || '')}</span></div></div>`);
}
