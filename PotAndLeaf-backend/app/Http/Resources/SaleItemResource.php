<?php

namespace App\Http\Resources;

use App\Models\SaleItem;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** @mixin SaleItem */
class SaleItemResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id'            => $this->id,
            'product_id'    => $this->product_id,
            'product_name'  => $this->product_name,
            'product_batch_id' => $this->product_batch_id,
            'batch_no'      => $this->product_batch_id ? $this->whenLoaded('batch', fn () => $this->batch?->batch_no) : null,
            'hsn_code'      => $this->hsn_code,
            ...\App\Support\PackInfo::for($this->product_id, $this->qty),
            'qty'           => (float) $this->qty,
            'rate'          => (float) $this->rate,
            'discount'      => (float) $this->discount,
            'gst_rate'      => (float) $this->gst_rate,
            'taxable_value' => (float) $this->taxable_value,
            'cgst_amount'   => (float) $this->cgst_amount,
            'sgst_amount'   => (float) $this->sgst_amount,
            'igst_amount'   => (float) $this->igst_amount,
            'line_total'    => (float) $this->line_total,
        ];
    }
}
