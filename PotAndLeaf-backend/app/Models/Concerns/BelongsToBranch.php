<?php

namespace App\Models\Concerns;

use App\Support\BranchScope;

/** A record that belongs to one branch or godown: location_id is filled on create when the form did not send it. */
trait BelongsToBranch
{
    public static function bootBelongsToBranch(): void
    {
        static::creating(function ($model) {
            if (filled($model->location_id) || blank($model->company_id) || ! BranchScope::tableHasLocation($model->getTable())) {
                return;
            }
            $model->location_id = BranchScope::defaultFor($model->company_id);
        });
    }

    public function initializeBelongsToBranch(): void
    {
        $this->mergeFillable(['location_id']);
    }
}
