<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class LandscapePettyCash extends Model
{
    use HasUuids;

    protected $table = 'landscape_petty_cash';

    protected $fillable = ['company_id', 'location_id', 'project_id', 'scope', 'user_id', 'given_to', 'amount', 'given_on', 'note', 'status', 'voucher_group', 'created_by'];

    protected function casts(): array
    {
        return ['given_on' => 'date', 'amount' => 'decimal:2'];
    }
}
