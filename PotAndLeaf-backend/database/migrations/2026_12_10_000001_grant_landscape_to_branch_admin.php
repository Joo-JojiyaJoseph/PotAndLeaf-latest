<?php

use App\Models\Permission;
use App\Models\Role;
use Illuminate\Database\Migrations\Migration;

/** Branch Admin (and Manager) run a landscape branch too: give them the Landscape permissions. */
return new class extends Migration
{
    public function up(): void
    {
        $ids = Permission::where('name', 'like', 'landscape.%')->pluck('id');
        foreach (['branch-admin', 'manager'] as $slug) {
            Role::where('slug', $slug)->first()?->permissions()->syncWithoutDetaching($ids);
        }
    }

    public function down(): void
    {
    }
};
