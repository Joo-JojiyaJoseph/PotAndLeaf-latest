<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** One line of a project's change history. Never edited or deleted. */
class LandscapeProjectChange extends Model
{
    use HasUuids;

    protected $fillable = ['company_id', 'project_id', 'kind', 'item_name', 'old_value', 'new_value', 'old_number', 'new_number', 'price_before', 'price_effect', 'price_after', 'reason', 'changed_on', 'extra', 'changed_by'];

    protected function casts(): array
    {
        return ['changed_on' => 'date', 'extra' => 'array'];
    }
}
