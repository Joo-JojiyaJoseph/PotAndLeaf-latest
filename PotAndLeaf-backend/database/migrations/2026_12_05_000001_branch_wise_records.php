<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Branch-wise data everywhere: receipts, supplier payments, purchase returns, purchase orders,
 * advance orders and bulk splits get a branch / godown, and older records that had none are given
 * their company's main location so a branch filter finds them.
 */
return new class extends Migration
{
    private array $add = ['customer_receipts', 'supplier_payments', 'purchase_returns', 'purchase_orders', 'advance_orders', 'bulk_splits'];

    private array $backfill = ['customer_receipts', 'supplier_payments', 'purchase_returns', 'purchase_orders', 'advance_orders', 'bulk_splits',
        'sales', 'purchases', 'sales_returns', 'rentals', 'production_orders', 'damage_entries', 'backorders', 'accounting_transactions'];

    public function up(): void
    {
        foreach ($this->add as $t) {
            if (Schema::hasTable($t) && ! Schema::hasColumn($t, 'location_id')) {
                Schema::table($t, function (Blueprint $table) {
                    $table->uuid('location_id')->nullable()->index();
                });
            }
        }

        $main = DB::table('locations')->orderByDesc('is_default')->orderBy('name')->get(['id', 'company_id', 'is_default'])
            ->groupBy('company_id')->map(fn ($rows) => $rows->first()->id);

        // A sale's own payments keep the sale's branch.
        if (Schema::hasTable('accounting_transactions') && Schema::hasColumn('accounting_transactions', 'location_id') && Schema::hasTable('sales')) {
            DB::statement("UPDATE accounting_transactions SET location_id = (SELECT s.location_id FROM sales s WHERE s.id = accounting_transactions.source_id) WHERE location_id IS NULL AND source_type = 'sale_payment'");
        }

        foreach ($this->backfill as $t) {
            if (! Schema::hasTable($t) || ! Schema::hasColumn($t, 'location_id') || ! Schema::hasColumn($t, 'company_id')) {
                continue;
            }
            foreach ($main as $companyId => $locationId) {
                DB::table($t)->where('company_id', $companyId)->whereNull('location_id')->update(['location_id' => $locationId]);
            }
        }
    }

    public function down(): void
    {
        foreach ($this->add as $t) {
            if (Schema::hasTable($t) && Schema::hasColumn($t, 'location_id')) {
                Schema::table($t, fn (Blueprint $table) => $table->dropColumn('location_id'));
            }
        }
    }
};
