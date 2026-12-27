const _=.09290304,y=t=>Math.round(Number(t||0)*_*100)/100,T=t=>Math.round(Number(t||0)/_*100)/100,g=t=>Number(t).toLocaleString("en-IN",{maximumFractionDigits:2});function f(t){return t==null||t===""||Number(t)===0?"":`${g(y(t))} sq m (${g(t)} sq ft)`}const e=t=>String(t??"").replace(/[&<>"']/g,a=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[a]),d=t=>"₹"+Number(t||0).toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2}),l=t=>t?new Date(t).toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"}):"",w=`
  *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#1a1a1a;margin:0;padding:24px}
  h1{font-size:20px;margin:0;color:#2f5233;letter-spacing:1px} h2{font-size:13px;margin:16px 0 6px;color:#2f5233}
  .top{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #2f5233;padding-bottom:10px;margin-bottom:12px}
  .co{font-size:16px;font-weight:bold;color:#2f5233} .muted{color:#666;font-size:11px;line-height:1.5}
  table{width:100%;border-collapse:collapse;margin-top:6px} th,td{padding:6px 7px;border-bottom:1px solid #e5e5e5;text-align:left;vertical-align:top}
  th{background:#f4f7f4;font-size:10px;text-transform:uppercase;color:#555} .r{text-align:right} .tot td{border:0;padding:3px 7px}
  .grand td{font-size:14px;font-weight:bold;border-top:2px solid #2f5233} .box{border:1px solid #ddd;border-radius:6px;padding:10px;margin-top:8px}
  .sign{display:flex;gap:40px;margin-top:60px} .sign div{flex:1;border-top:1px solid #333;padding-top:6px;text-align:center;font-size:11px}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px} .terms{white-space:pre-line;font-size:11px;line-height:1.6}
  @media print{body{padding:10px}}`;function m(t,a,s){return`<div class="top"><div><div class="co">${e(t.legal_name||t.name)}</div><div class="muted">${t.gst_number?`GSTIN: ${e(t.gst_number)}<br>`:""}${e(t.address||"")}${t.phone?`<br>Ph: ${e(t.phone)}`:""}</div></div>
  <div style="text-align:right"><h1>${e(a)}</h1><div class="muted">${s.map(e).join("<br>")}</div></div></div>`}function $(t){const a=window.open("","_blank","width=900,height=1000");a&&(a.document.open(),a.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>${w}</style></head><body>${t}<script>window.onload=function(){setTimeout(function(){window.print();},300)}<\/script></body></html>`),a.document.close())}const u=t=>`<div class="grid2"><div class="box"><div class="muted">CLIENT</div><b>${e(t.customer_name||"—")}</b><div class="muted">${e(t.customer_phone||"")}</div></div>
  <div class="box"><div class="muted">WORK / SITE</div><b>${e(t.title)}</b> · ${e(t.service)}<div class="muted">${e(t.site_address||"")}${t.site_area_sqft?` · ${f(t.site_area_sqft)}`:""}</div></div></div>`;function x(t){const a=[];t.area_sqft&&t.rate_per_sqft&&a.push([`Work charge — ${f(t.area_sqft)} × ${d(t.rate_per_sqft)} per sq ft`,t.area_sqft*t.rate_per_sqft]);const s=(t.items??[]).map(i=>`<tr><td>${e(i.name)} <span class="muted">(${e(i.kind)})</span></td><td class="r">${i.qty}${i.unit?` ${e(i.unit)}`:""}</td><td class="r">${d(i.rate)}</td><td class="r">${d(i.amount)}</td></tr>`).join(""),r=[["Planting cost",t.planting_cost],["Service charge",t.service_charge],...(t.extra_charges??[]).length?t.extra_charges.map(i=>[i.label,i.amount]):[["Other charges",t.other_charge]]].filter(([,i])=>Number(i)>0);return`<table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>
    ${a.map(([i,c])=>`<tr><td>${e(i)}</td><td></td><td></td><td class="r">${d(c)}</td></tr>`).join("")}${s}
    ${r.map(([i,c])=>`<tr><td>${e(i)}</td><td></td><td></td><td class="r">${d(c)}</td></tr>`).join("")}</tbody></table>
  <table class="tot" style="width:300px;margin-left:auto"><tr><td>Subtotal</td><td class="r">${d(t.subtotal)}</td></tr>
    ${t.gst_amount>0?`<tr><td>GST ${t.gst_percent}%</td><td class="r">${d(t.gst_amount)}</td></tr>`:""}
    ${t.discount>0?`<tr><td>Discount</td><td class="r">−${d(t.discount)}</td></tr>`:""}
    <tr class="grand"><td>Total</td><td class="r">${d(t.total)}</td></tr></table>`}function E({company:t,project:a,estimate:s}){$(`${m(t,"ESTIMATE",[`No. ${s.estimate_no}`,`Date ${l(s.created_at)}`,s.valid_until?`Valid until ${l(s.valid_until)}`:""].filter(Boolean))}
  ${u(a)}${x(s)}
  ${s.notes?`<h2>Notes</h2><div class="terms">${e(s.notes)}</div>`:""}
  ${s.terms?`<h2>Terms &amp; conditions</h2><div class="terms">${e(s.terms)}</div>`:""}
  <p class="muted" style="margin-top:16px">This is an estimate, not a tax invoice. Final amount follows any change in area, plants or scope agreed with you.</p>`)}function S({company:t,project:a,estimate:s}){$(`${m(t,"WORK ORDER",[`No. ${a.work_order_no}`,`Date ${l(a.work_order_date)}`,`Estimate ${s?.estimate_no??""}`])}
  ${u(a)}
  ${s?x(s):""}
  <div class="grid2" style="margin-top:10px"><div class="box">Advance received: <b>${d(a.advance_received)}</b></div><div class="box">Balance on completion: <b>${d((s?.total??a.quoted_amount)-a.advance_received)}</b></div></div>
  <div class="box">Work starts: <b>${l(a.start_date)||"to be agreed"}</b> · Expected end: <b>${l(a.end_date)||"to be agreed"}</b></div>
  <h2>Terms &amp; conditions</h2><div class="terms">${e(a.work_order_terms||"")}</div>
  <div class="sign"><div>Client signature &amp; date<br><span class="muted">${e(a.customer_name||"")}</span></div><div>For ${e(t.name)}<br><span class="muted">Authorised signatory</span></div></div>`)}function N({company:t,project:a,estimate:s,report:r,entries:i,commissions:c}){const b=(r.days??[]).map(n=>`<tr><td>${l(n.date)}</td><td class="r">${d(n.labour)}</td><td class="r">${d(n.expense)}</td><td class="r">${d(n.total)}</td><td class="r">${d(n.running)}</td></tr>`).join(""),h=(i??[]).map(n=>`<tr><td>${l(n.work_date)}</td><td>${n.type==="labour"?"Labour":`Expense${n.category?` · ${e(n.category)}`:""}`}</td><td>${e(n.name)}</td><td class="r">${n.type==="labour"?`${n.qty} × ${d(n.rate)}`:""}</td><td class="r">${d(n.amount)}</td></tr>`).join(""),p=Object.entries(r.expense_by_category??{}).map(([n,v])=>`<tr><td>Expenses — ${e(n)}</td><td class="r">${d(v)}</td></tr>`).join(""),o=(c??[]).map(n=>`<tr><td>${e(n.staff_name)} <span class="muted">(${e(n.role)})</span></td><td class="r">${d(n.amount)}</td></tr>`).join("");$(`${m(t,"PROJECT REPORT",[a.project_no,a.title,a.completed_at?`Completed ${l(a.completed_at)}`:`Status ${a.status}`])}
  ${u(a)}
  <h2>Estimate vs actual</h2>
  <table class="tot"><tr><td>Estimate ${e(s?.estimate_no??"")} — total agreed</td><td class="r">${d(r.contract_value)}</td></tr>
  <tr><td>Less GST collected</td><td class="r">−${d(r.estimate_gst)}</td></tr>
  <tr><td><b>Net revenue</b></td><td class="r"><b>${d(r.net_revenue)}</b></td></tr>
  <tr><td>Labour (actual)</td><td class="r">−${d(r.labour)}</td></tr>${p.replace(/class="r"/g,'class="r"')}
  <tr><td>Total actual cost</td><td class="r">−${d(r.actual_cost)}</td></tr>
  <tr class="grand"><td>Profit${r.margin_percent!=null?` (${r.margin_percent}%)`:""}</td><td class="r">${d(r.profit)}</td></tr>
  ${r.commission>0?`${o}<tr><td>Commission total</td><td class="r">−${d(r.commission)}</td></tr><tr class="grand"><td>Profit after commission</td><td class="r">${d(r.profit_after_commission)}</td></tr>`:""}</table>
  <h2>Day-wise cost</h2><table><thead><tr><th>Date</th><th class="r">Labour</th><th class="r">Expenses</th><th class="r">Day total</th><th class="r">Running</th></tr></thead><tbody>${b||'<tr><td colspan="5">No entries.</td></tr>'}</tbody></table>
  <h2>All entries</h2><table><thead><tr><th>Date</th><th>Type</th><th>Details</th><th class="r">Workers × wage</th><th class="r">Amount</th></tr></thead><tbody>${h}</tbody></table>
  <p class="muted" style="margin-top:14px">Internal report — not for the client.</p>`)}function R({company:t,project:a,estimate:s,report:r,changes:i,payments:c}){const b=(i??[]).slice().reverse().map(o=>`<tr><td>${l(o.at)}</td><td>${e(o.item_name||o.kind)}${o.old_value||o.new_value?` <span class="muted">(${e(o.old_value||"—")} → ${e(o.new_value||"—")})</span>`:""}</td><td class="r">${o.price_effect>=0?"":"−"}${d(Math.abs(o.price_effect))}</td></tr>`).join(""),h=(c??[]).filter(o=>o.status==="received").map(o=>`<tr><td>${l(o.paid_on)}</td><td>Received (${e(o.mode)})</td><td class="r">${d(o.amount)}</td></tr>`).join(""),p=(o,n,v="")=>Number(n)>0?`<tr><td>${o}</td><td class="r">${v}${d(n)}</td></tr>`:"";$(`${m(t,"FINAL BILL",[a.project_no,a.title,a.completed_at?`Completed ${l(a.completed_at)}`:`Status ${a.status}`])}
  ${u(a)}
  <table class="tot" style="width:100%"><tr><td>Work as agreed — ${e(s?.estimate_no??"")}</td><td class="r">${d(r.original_value??r.contract_value)}</td></tr>
  ${b?`<tr><td colspan="2"><b>Changes made during the work</b><table style="margin-top:4px"><tbody>${b}</tbody></table></td></tr>`:""}
  ${(a.bill_lines??[]).length?a.bill_lines.map(o=>p(e(o.label),o.amount,o.kind==="less"?"−":"+")).join(""):`${p(`Extra amount${a.extra_note?` — ${e(a.extra_note)}`:""}`,r.extra_amount,"+")}
  ${p("Discount",r.final_discount,"−")}`}${p("Plants returned",r.returns_value,"−")}
  <tr class="grand"><td>Total</td><td class="r">${d(r.contract_value)}</td></tr>
  ${h?`<tr><td colspan="2"><b>Payments received</b><table style="margin-top:4px"><tbody>${h}</tbody></table></td></tr>`:""}
  <tr><td>Received so far</td><td class="r">${d(r.advance_received)}</td></tr>
  <tr class="grand"><td>Balance to pay</td><td class="r">${d(r.balance_due)}</td></tr></table>
  <p class="muted" style="margin-top:16px">Thank you for choosing ${e(t.name)}.</p>`)}function D({company:t,project:a,movement:s}){const r=s.type==="return";$(`${m(t,r?"PLANT RETURN VOUCHER":"PLANT DELIVERY ISSUE",[`No. ${s.movement_no}`,`Date ${l(s.moved_on)}`,a.project_no])}
  ${u(a)}
  <table><thead><tr><th>Plant</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Value</th></tr></thead><tbody>
  <tr><td>${e(s.product_name)}</td><td class="r">${s.qty}</td><td class="r">${d(s.bill_rate)}</td><td class="r">${d(s.amount)}</td></tr></tbody></table>
  <div class="grid2" style="margin-top:10px"><div class="box">${r?"Returned to branch":"Taken from branch"}: <b>${e(s.branch||"—")}</b></div>
  <div class="box">Status: <b>${e(s.status==="done"?r?"Approved":"Issued":s.status)}</b>${s.approved_by?` · by ${e(s.approved_by)}`:""}</div></div>
  ${s.note?`<div class="box">${e(s.note)}</div>`:""}
  <p class="muted" style="margin-top:10px">${r?"The value of the returned plants is deducted from what the customer owes on this project.":"No bill is made at issue. The plants are charged to the project."}</p>
  <div class="sign"><div>Received by<br><span class="muted">${e(a.customer_name||"")}</span></div><div>For ${e(t.name)}<br><span class="muted">Authorised signatory</span></div></div>`)}function k({company:t,transfer:a}){const s=(a.narration??"").replace(/^Cash transfer:[^·]*·?\s*/,"");$(`${m(t,"CASH HANDOVER SLIP",[`No. ${a.voucher_no??""}`,`Date ${l(a.date)}`])}
  <div class="grid2"><div class="box"><div class="muted">CASH GIVEN BY (FROM)</div><b style="font-size:15px">${e(a.from||"—")}</b></div>
  <div class="box"><div class="muted">CASH RECEIVED AT (TO)</div><b style="font-size:15px">${e(a.to||"—")}</b></div></div>
  <table><thead><tr><th>Details</th><th class="r">Amount</th></tr></thead><tbody>
  <tr><td>Cash handed over from <b>${e(a.from||"")}</b> to <b>${e(a.to||"")}</b>${s?`<div class="muted">${e(s)}</div>`:""}</td><td class="r"><b>${d(a.amount)}</b></td></tr></tbody></table>
  ${a.status==="cancelled"||a.status==="rejected"?`<div class="box" style="color:#b00020"><b>This transfer is ${a.status==="rejected"?"refused":"cancelled"}. Do not accept this slip.</b></div>`:""}
  ${a.status==="pending"?'<div class="box" style="color:#8a6100"><b>Waiting for the receiving branch to accept. The cash enters its cash book only after it accepts.</b></div>':""}
  <p class="muted" style="margin-top:10px">The amount is taken out of the ${e(a.from||"sending")} cash book and added to the ${e(a.to||"receiving")} cash book.</p>
  <div class="sign"><div>Handed over by<br><span class="muted">${e(a.from||"")}</span></div><div>Received by<br><span class="muted">${e(a.to||"")}</span></div></div>`)}export{R as a,T as b,D as c,E as d,S as e,f,N as g,k as p,y as s};
