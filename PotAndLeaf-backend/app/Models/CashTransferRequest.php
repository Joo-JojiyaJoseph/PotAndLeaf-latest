<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** Cash sent to a branch that the receiving branch must accept before it enters its cash book. */
class CashTransferRequest extends Model
{
    use HasUuids;

    protected $fillable = ['company_id', 'group_id', 'from_location_id', 'to_location_id', 'amount', 'transfer_date', 'purpose', 'narration', 'status', 'requested_by', 'decided_by', 'decided_at', 'decision_note'];

    protected function casts(): array
    {
        return ['amount' => 'decimal:2', 'transfer_date' => 'date', 'decided_at' => 'datetime'];
    }
}
