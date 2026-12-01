<?php

namespace App\Support;

use App\Models\Location;
use Illuminate\Support\Facades\Schema;

/**
 * Branch-wise data. A person based at one branch or godown sees and records only that location's
 * data; a super admin and an Administrator (not tied to a location) see every branch of the company.
 */
class BranchScope
{
    /** @var array<string, bool> */
    private static array $hasColumn = [];

    /** The location the signed-in person is restricted to, or null when they can see every branch. */
    public static function id(): ?string
    {
        $request = request();
        $user = $request?->user();
        $company = $request?->attributes->get('company');
        if (! $user || ! $company || $user->is_super_admin) {
            return null;
        }

        return $user->locationIdFor($company->id);
    }

    public static function tableHasLocation(string $table): bool
    {
        return self::$hasColumn[$table] ??= Schema::hasColumn($table, 'location_id');
    }

    /** Where a new record of this company goes when the form did not say: own location, the one asked for, else the main one. */
    public static function defaultFor(int|string $companyId): ?string
    {
        $own = self::id();
        if ($own) {
            return $own;
        }
        $asked = request()?->input('location_id');
        if (filled($asked) && is_string($asked)
            && Location::forCompany($companyId)->where('is_active', true)->whereKey($asked)->exists()) {
            return $asked;
        }

        return Location::forCompany($companyId)->where('is_active', true)->orderByDesc('is_default')->orderBy('name')->value('id');
    }
}
