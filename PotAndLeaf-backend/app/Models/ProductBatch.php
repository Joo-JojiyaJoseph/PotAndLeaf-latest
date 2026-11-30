<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * A received lot of one product, created when a purchase is confirmed. Each
 * batch carries its own barcode (see BarcodeGenerator::forBatch). Phase 1 uses
 * this for labelling and traceability; remaining_qty/status are reserved for
 * batch-level costing later.
 */
class ProductBatch extends Model
{
    use HasUuids;

    protected $fillable = [
        'company_id', 'product_id', 'purchase_id', 'purchase_item_id', 'production_order_id', 'supervisor_id', 'bulk_split_id', 'supplier_id',
        'location_id', 'batch_no', 'barcode', 'qty', 'remaining_qty', 'cost_price',
        'status', 'received_at', 'pack_size', 'pack_unit',
    ];

    protected function casts(): array
    {
        return [
            'qty'           => 'decimal:3',
            'remaining_qty' => 'decimal:3',
            'cost_price'    => 'decimal:4',
            'received_at'   => 'datetime',
        ];
    }

    public function product(): BelongsTo
    {
        return $this->belongsTo(Product::class);
    }

    public function company(): BelongsTo
    {
        return $this->belongsTo(Company::class);
    }

    public function purchase(): BelongsTo
    {
        return $this->belongsTo(Purchase::class);
    }

    public function productionOrder(): BelongsTo
    {
        return $this->belongsTo(ProductionOrder::class);
    }

    public function supervisor(): BelongsTo
    {
        return $this->belongsTo(User::class, 'supervisor_id');
    }

    public function purchaseItem(): BelongsTo
    {
        return $this->belongsTo(PurchaseItem::class);
    }

    public function supplier(): BelongsTo
    {
        return $this->belongsTo(Supplier::class);
    }

    public function bulkSplit(): BelongsTo
    {
        return $this->belongsTo(BulkSplit::class, 'bulk_split_id');
    }

    /** Where the batch was received (used by the production batches report). */
    public function location(): BelongsTo
    {
        return $this->belongsTo(Location::class);
    }

    public function scopeForCompany($query, int|string $companyId)
    {
        return $query->where('company_id', $companyId);
    }
}
