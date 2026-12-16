<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class LandscapePayment extends Model
{
    use HasUuids;

    protected $fillable = ['company_id', 'project_id', 'amount', 'mode', 'paid_on', 'note', 'voucher_group', 'status', 'created_by'];

    protected function casts(): array
    {
        return ['paid_on' => 'date', 'amount' => 'decimal:2'];
    }
}
