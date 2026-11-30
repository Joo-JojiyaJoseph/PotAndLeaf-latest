<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Per-row prices (MRP / wholesale / dealer) and unit on a split row. Safe to run on any database:
 * it only adds what is missing, and fixes a unit_id column that was created with a number type
 * (unit ids are UUIDs).
 */
return new class extends Migration
{
    public function up(): void
    {
        $cols = collect(Schema::getColumns('bulk_split_items'))->keyBy('name');

        if ($cols->has('unit_id') && ! str_contains(strtolower((string) $cols['unit_id']['type_name']), 'char') && ! str_contains(strtolower((string) $cols['unit_id']['type_name']), 'uuid')) {
            Schema::table('bulk_split_items', fn (Blueprint $t) => $t->dropColumn('unit_id'));
            $cols->forget('unit_id');
        }

        Schema::table('bulk_split_items', function (Blueprint $t) use ($cols) {
            if (! $cols->has('mrp')) {
                $t->decimal('mrp', 14, 2)->nullable();
            }
            if (! $cols->has('wholesale_price')) {
                $t->decimal('wholesale_price', 14, 2)->nullable();
            }
            if (! $cols->has('dealer_price')) {
                $t->decimal('dealer_price', 14, 2)->nullable();
            }
            if (! $cols->has('unit_id')) {
                $t->uuid('unit_id')->nullable();
            }
        });
    }

    public function down(): void
    {
        $have = collect(Schema::getColumns('bulk_split_items'))->pluck('name');
        $drop = $have->intersect(['mrp', 'wholesale_price', 'dealer_price', 'unit_id'])->values()->all();
        if ($drop) {
            Schema::table('bulk_split_items', fn (Blueprint $t) => $t->dropColumn($drop));
        }
    }
};
