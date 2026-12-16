<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** Money spent out of a petty-cash advance, or unspent cash handed back. */
class LandscapePettySpend extends Model
{
    use HasUuids;

    protected $fillable = ['company_id', 'petty_cash_id', 'project_id', 'kind', 'category', 'what', 'amount', 'spent_on', 'status', 'voucher_group', 'created_by'];

    protected function casts(): array
    {
        return ['spent_on' => 'date', 'amount' => 'decimal:2'];
    }
}
