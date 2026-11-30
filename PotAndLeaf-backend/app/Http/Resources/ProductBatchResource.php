<?php

namespace App\Http\Resources;

use App\Models\ProductBatch;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** @mixin ProductBatch */
class ProductBatchResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id'            => $this->id,
            'batch_no'      => $this->batch_no,
            'barcode'       => $this->barcode,
            'qty'           => (float) $this->qty,
            'remaining_qty' => (float) $this->remaining_qty,
            'cost_price'    => (float) $this->cost_price,
            ...((float) $this->pack_size > 0
                ? ['pack_size' => (float) $this->pack_size, 'pack_unit' => $this->pack_unit, 'pack_total' => round((float) $this->remaining_qty * (float) $this->pack_size, 3)]
                : \App\Support\PackInfo::for($this->product_id, $this->remaining_qty)),
            'status'        => $this->status,
            'received_at'   => optional($this->received_at)->toIso8601String(),
            'purchase_id'   => $this->purchase_id,
            'purchase_no'   => $this->whenLoaded('purchase', fn () => $this->purchase?->purchase_no),
            'supplier'      => $this->whenLoaded('supplier', fn () => $this->supplier?->name),
            'product'       => $this->whenLoaded('product', fn () => [
                'id'    => $this->product?->id,
                'sku'   => $this->product?->sku,
                'name'  => $this->product?->name,
                'mrp'   => (float) $this->product?->mrp,
                'price' => (float) $this->product?->retail_price,
            ]),
        ];
    }
}
