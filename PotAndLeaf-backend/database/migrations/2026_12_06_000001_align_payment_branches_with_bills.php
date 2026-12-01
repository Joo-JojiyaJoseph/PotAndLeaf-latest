<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * A payment or receipt made against a bill belongs to that bill's branch. Earlier ones were put on the
 * main branch whatever the bill's branch was, so the Cash / Bank book of the bill's branch looked empty.
 * This moves them (and the cash / bank book entries they posted) to the bill's branch.
 */
return new class extends Migration
{
    public function up(): void
    {
        $this->align('supplier_payments', 'purchase_id', 'purchases', 'supplier_payment');
        $this->align('customer_receipts', 'sale_id', 'sales', 'customer_receipt');
    }

    private function align(string $table, string $fk, string $billTable, string $sourceType): void
    {
        foreach ([$table, $billTable] as $t) {
            if (! Schema::hasTable($t) || ! Schema::hasColumn($t, 'location_id')) {
                return;
            }
        }
        if (! Schema::hasColumn($table, $fk)) {
            return;
        }

        DB::statement("UPDATE {$table} SET location_id = (SELECT b.location_id FROM {$billTable} b WHERE b.id = {$table}.{$fk}) "
            ."WHERE {$fk} IS NOT NULL AND EXISTS (SELECT 1 FROM {$billTable} b WHERE b.id = {$table}.{$fk} AND b.location_id IS NOT NULL)");

        if (Schema::hasTable('accounting_transactions') && Schema::hasColumn('accounting_transactions', 'location_id')) {
            DB::statement("UPDATE accounting_transactions SET location_id = (SELECT p.location_id FROM {$table} p WHERE p.id = accounting_transactions.source_id) "
                ."WHERE source_type = '{$sourceType}' AND EXISTS (SELECT 1 FROM {$table} p WHERE p.id = accounting_transactions.source_id AND p.location_id IS NOT NULL)");
        }
    }

    public function down(): void
    {
        // Nothing to undo: the old branch was a default, not data.
    }
};
