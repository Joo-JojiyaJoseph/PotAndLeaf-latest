<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Customers and suppliers belong to a branch. Existing ones go to the branch of their first bill
 * (or the company's main location when they have none), so each branch keeps the people it served.
 */
return new class extends Migration
{
    public function up(): void
    {
        foreach (['customers', 'suppliers'] as $t) {
            if (Schema::hasTable($t) && ! Schema::hasColumn($t, 'location_id')) {
                Schema::table($t, fn (Blueprint $table) => $table->uuid('location_id')->nullable()->index());
            }
        }

        $main = DB::table('locations')->orderByDesc('is_default')->orderBy('name')->get(['id', 'company_id'])
            ->groupBy('company_id')->map(fn ($rows) => $rows->first()->id);

        $map = ['customers' => ['sales', 'customer_id'], 'suppliers' => ['purchases', 'supplier_id']];
        foreach ($map as $table => [$billTable, $fk]) {
            if (! Schema::hasTable($table) || ! Schema::hasTable($billTable) || ! Schema::hasColumn($billTable, 'location_id')) {
                continue;
            }
            DB::table($table)->whereNull('location_id')->orderBy('id')->each(function ($row) use ($table, $billTable, $fk, $main) {
                $loc = DB::table($billTable)->where($fk, $row->id)->whereNotNull('location_id')->orderBy('created_at')->value('location_id')
                    ?? ($main[$row->company_id] ?? null);
                if ($loc) {
                    DB::table($table)->where('id', $row->id)->update(['location_id' => $loc]);
                }
            });
        }
    }

    public function down(): void
    {
        foreach (['customers', 'suppliers'] as $t) {
            if (Schema::hasTable($t) && Schema::hasColumn($t, 'location_id')) {
                Schema::table($t, fn (Blueprint $table) => $table->dropColumn('location_id'));
            }
        }
    }
};
