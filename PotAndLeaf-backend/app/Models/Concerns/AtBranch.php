<?php

namespace App\Models\Concerns;

use App\Support\BranchScope;

/**
 * Customers and suppliers belong to one branch. Someone based at a branch only ever sees their own;
 * HO and Company Admin see all, or one branch when they pick it in the branch filter.
 */
trait AtBranch
{
    public function scopeAtBranch($query, ?string $locationId = null)
    {
        if (! BranchScope::tableHasLocation($this->getTable())) {
            return $query;
        }
        $loc = BranchScope::id() ?? $locationId ?? request()?->query('location_id');
        if (blank($loc) || $loc === 'all') {
            return $query;
        }

        return $query->where($this->getTable().'.location_id', $loc);
    }

    public function location()
    {
        return $this->belongsTo(\App\Models\Location::class);
    }
}
