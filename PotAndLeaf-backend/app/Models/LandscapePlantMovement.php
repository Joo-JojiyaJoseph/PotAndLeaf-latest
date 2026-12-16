<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** Plants issued to a landscape project (delivery issue) or returned from it. */
class LandscapePlantMovement extends Model
{
    use HasUuids;

    protected $fillable = ['company_id', 'project_id', 'type', 'movement_no', 'product_id', 'product_name', 'qty', 'cost_rate', 'bill_rate', 'amount', 'location_id', 'moved_on', 'status', 'note', 'reject_reason', 'requested_by', 'approved_by', 'approved_at'];

    protected function casts(): array
    {
        return ['moved_on' => 'date', 'approved_at' => 'datetime', 'qty' => 'decimal:3'];
    }
}
