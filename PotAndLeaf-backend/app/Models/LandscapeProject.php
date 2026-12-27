<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** A landscaping job handled by a branch marked as a landscape division. */
class LandscapeProject extends Model
{
    use HasUuids;

    public const SERVICES = [
        'outdoor_landscaping' => 'Outdoor landscaping',
        'indoor_landscaping'  => 'Indoor landscaping',
        'contract_planting'   => 'Contract planting',
        'garden_modification' => 'Garden modification',
        'lawn'                => 'Lawn',
        'irrigation'          => 'Irrigation',
        'maintenance'         => 'Maintenance (AMC)',
        'design'              => 'Garden design',
        'installation'        => 'Planting / installation',
        'other'               => 'Other',
    ];

    public const PLAN_TYPES = ['none' => 'No plan', '2d' => '2D plan', '3d' => '3D plan', 'both' => '2D and 3D plan'];

    public const STATUSES = ['enquiry', 'quoted', 'approved', 'in_progress', 'completed', 'cancelled'];

    protected $fillable = [
        'company_id', 'location_id', 'customer_id', 'project_no', 'title', 'customer_name', 'customer_phone',
        'service_type', 'site_address', 'site_area_sqft', 'visit_date', 'start_date', 'end_date',
        'quoted_amount', 'advance_received', 'status', 'notes', 'created_by',
        'lead_source', 'plan_type', 'requirements', 'items_needed', 'plan_files', 'report_sent_at',
        'signed_at', 'signed_by', 'extra_amount', 'extra_note', 'final_discount',
        'work_order_no', 'work_order_date', 'work_order_terms', 'approved_estimate_id', 'approved_at', 'completed_at', 'completion_note', 'bill_lines', 'completion_details',
    ];

    protected function casts(): array
    {
        return [
            'site_area_sqft'   => 'decimal:2',
            'quoted_amount'    => 'decimal:2',
            'advance_received' => 'decimal:2',
            'visit_date'       => 'date',
            'start_date'       => 'date',
            'end_date'         => 'date',
            'work_order_date'  => 'date',
            'approved_at'      => 'datetime',
            'plan_files'       => 'array',
            'report_sent_at'   => 'datetime',
            'signed_at'        => 'datetime',
            'extra_amount'     => 'decimal:2',
            'final_discount'   => 'decimal:2',
            'completed_at'     => 'datetime',
            'bill_lines'       => 'array',
            'completion_details' => 'array',
        ];
    }

    public function scopeForCompany($query, int|string $companyId)
    {
        return $query->where('company_id', $companyId);
    }

    public function company()
    {
        return $this->belongsTo(Company::class);
    }

    public function location()
    {
        return $this->belongsTo(Location::class);
    }

    public function estimates()
    {
        return $this->hasMany(LandscapeEstimate::class, 'project_id')->orderBy('revision');
    }

    public function entries()
    {
        return $this->hasMany(LandscapeWorkEntry::class, 'project_id')->orderBy('work_date')->orderBy('created_at');
    }

    public function changes()
    {
        return $this->hasMany(LandscapeProjectChange::class, 'project_id');
    }

    public function commissions()
    {
        return $this->hasMany(LandscapeCommission::class, 'project_id');
    }
}
