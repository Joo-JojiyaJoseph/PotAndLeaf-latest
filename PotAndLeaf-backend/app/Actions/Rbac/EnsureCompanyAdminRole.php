<?php

namespace App\Actions\Rbac;

use App\Models\Company;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Support\Facades\DB;

/**
 * Ensures the global protected "Administrator" role exists and optionally
 * assigns it to a user within a company. Idempotent.
 */
class EnsureCompanyAdminRole
{
    public function handle(Company $company, ?User $assignTo = null): Role
    {
        return DB::transaction(function () use ($company, $assignTo) {
            $role = Role::firstOrCreate(
                ['slug' => 'administrator'],
                ['name' => 'Company Admin', 'description' => 'Full access to this company and all its branches.', 'is_system' => true],
            );

            $wildcard = Permission::where('name', '*')->first();
            if ($wildcard) {
                $role->permissions()->syncWithoutDetaching([$wildcard->id]);
            }

            if ($assignTo) {
                DB::table('role_user')->updateOrInsert(
                    ['user_id' => $assignTo->id, 'company_id' => $company->id],
                    ['role_id' => $role->id, 'updated_at' => now(), 'created_at' => now()],
                );
            }

            return $role;
        });
    }
}
