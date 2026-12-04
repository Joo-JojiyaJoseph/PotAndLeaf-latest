<?php

namespace App\Models;

use App\Enums\CustomerStatus;
use App\Enums\CustomerType;
use App\Models\Concerns\HasAuditColumns;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class Customer extends Model
{
    use HasAuditColumns, HasFactory, HasUuids, \App\Models\Concerns\BelongsToBranch, \App\Models\Concerns\AtBranch;

    protected $fillable = [
        'company_id', 'customer_code', 'name', 'type', 'email', 'phone', 'whatsapp',
        'gst_number', 'address_line1', 'address_line2', 'city', 'state', 'pincode',
        'credit_days', 'credit_limit', 'opening_balance', 'outstanding', 'advance_balance',
        'loyalty_points', 'loyalty_tier', 'whatsapp_opt_in', 'notes', 'status', 'photo',];

    protected function casts(): array
    {
        return [
            'type'            => CustomerType::class,
            'status'          => CustomerStatus::class,
            'credit_limit'    => 'decimal:2',
            'opening_balance' => 'decimal:2',
            'outstanding'     => 'decimal:2',
            'advance_balance' => 'decimal:2',
            'loyalty_points'  => 'integer',
            'whatsapp_opt_in' => 'boolean',
        ];
    }

    public function scopeForCompany($query, int|string $companyId)
    {
        return $query->where('company_id', $companyId);
    }

    public function scopeSearch($query, ?string $term)
    {
        if (! $term) {
            return $query;
        }

        return $query->where(function ($q) use ($term) {
            $q->where('name', 'like', "%{$term}%")
                ->orWhere('customer_code', 'like', "%{$term}%")
                ->orWhere('phone', 'like', "%{$term}%")
                ->orWhere('gst_number', 'like', "%{$term}%");
        });
    }
}
