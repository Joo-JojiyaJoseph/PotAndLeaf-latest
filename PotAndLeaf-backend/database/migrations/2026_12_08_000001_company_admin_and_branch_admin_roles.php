<?php

use App\Models\Permission;
use App\Models\Role;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('roles')) {
            return;
        }

        // The company-wide "Administrator" is now called Company Admin (same role, same access).
        Role::where('slug', 'administrator')->update([
            'name' => 'Company Admin',
            'description' => 'Full access to this company and all its branches.',
        ]);

        // New role: Branch Admin = runs one branch only.
        $role = Role::firstOrCreate(['slug' => 'branch-admin'], ['name' => 'Branch Admin', 'is_system' => false]);
        $perm = Permission::query()->pluck('id', 'name');
        $prefixes = ['expenses.', 'suppliers.', 'products.', 'purchases.', 'inventory.', 'damage.', 'purchase_returns.', 'sales_returns.', 'stock_verifications.', 'bulk_splits.', 'sales.', 'customers.', 'payments.', 'receipts.', 'accounts.', 'commission.', 'loyalty.', 'whatsapp.', 'transfers.', 'locations.view', 'production.', 'rental.', 'landscape.', 'reports.', 'activity.', 'po.', 'advance.', 'backorder.', 'categories.', 'subcategories.', 'brands.', 'units.', 'users.view', 'users.create', 'users.update', 'roles.view'];
        $ids = $perm->filter(function ($id, $name) use ($prefixes) {
            foreach ($prefixes as $p) {
                if (str_ends_with($p, '.') ? str_starts_with($name, $p) : $name === $p) {
                    return true;
                }
            }

            return false;
        })->values()->all();
        $role->permissions()->syncWithoutDetaching($ids);
    }

    public function down(): void
    {
    }
};
