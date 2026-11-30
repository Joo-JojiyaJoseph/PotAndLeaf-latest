<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Pack content per purchase line and per batch: the same product can arrive as 10 per packet one
 * time and 5 per packet the next. The batch remembers its own content; the product's value is only the default.
 */
return new class extends Migration
{
    public function up(): void
    {
        foreach (['purchase_items', 'product_batches'] as $table) {
            $have = collect(Schema::getColumns($table))->pluck('name');
            Schema::table($table, function (Blueprint $t) use ($have) {
                if (! $have->contains('pack_size')) {
                    $t->decimal('pack_size', 14, 3)->nullable();
                }
                if (! $have->contains('pack_unit')) {
                    $t->string('pack_unit', 20)->nullable();
                }
            });
        }
    }

    public function down(): void
    {
        foreach (['purchase_items', 'product_batches'] as $table) {
            Schema::table($table, fn (Blueprint $t) => $t->dropColumn(['pack_size', 'pack_unit']));
        }
    }
};
