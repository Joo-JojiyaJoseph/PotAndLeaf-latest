<?php

namespace App\Http\Resources;

use App\Http\Resources\Concerns\ResolvesMediaUrls;
use App\Models\Customer;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** @mixin Customer */
class CustomerResource extends JsonResource
{
    use ResolvesMediaUrls;
    public function toArray(Request $request): array
    {
        $user = $request->user();
        $companyId = $this->company_id;

        return [
            'id'              => $this->id,
            'company_id'      => $companyId,
            'location_id'     => $this->location_id,
            'location'        => $this->relationLoaded('location') ? $this->location?->name : null,
            'customer_code'   => $this->customer_code,
            'name'            => $this->name,
            'photo'           => $this->mediaUrl($this->photo),
            'type'            => $this->type?->value,
            'email'           => $this->email,
            'phone'           => $this->phone,
            'whatsapp'        => $this->whatsapp,
            'gst_number'      => $this->gst_number,
            'address_line1'   => $this->address_line1,
            'address_line2'   => $this->address_line2,
            'city'            => $this->city,
            'state'           => $this->state,
            'pincode'         => $this->pincode,
            'credit_days'     => $this->credit_days,
            'credit_limit'    => (float) $this->credit_limit,
            'opening_balance' => (float) $this->opening_balance,
            // Old outstanding still unpaid (goes down as it is received).
            'opening_left'    => $openingLeft = app(\App\Services\ReceiptService::class)->openingLeft($this->resource),
            'opening_paid'    => round((float) $this->opening_balance - $openingLeft, 2),
            'outstanding'     => (float) $this->outstanding,
            'advance_balance' => (float) $this->advance_balance,
            'loyalty_points'  => (int) $this->loyalty_points,
            'whatsapp_opt_in' => $this->whatsapp_opt_in !== false,
            'notes'           => $this->notes,
            'status'          => $this->status?->value,
            'can'             => [
                'update' => $user?->hasPermission('customers.update', $companyId),
                'delete' => $user?->hasPermission('customers.delete', $companyId),
            ],
        ];
    }
}
