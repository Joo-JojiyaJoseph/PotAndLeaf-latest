<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Pack content: "1 sack contains 10 kg". A pack split opens whole packs and divides all of
 * their content into smaller packets (nothing is left over).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('products', function (Blueprint $t) {
            $t->decimal('pack_size', 14, 3)->nullable();
            $t->string('pack_unit', 20)->nullable();
        });
        Schema::table('bulk_splits', function (Blueprint $t) {
            $t->decimal('pack_size', 14, 3)->nullable();
            $t->string('pack_unit', 20)->nullable();
        });
        Schema::table('bulk_split_items', function (Blueprint $t) {
            $t->decimal('pack_content', 14, 3)->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('bulk_split_items', fn (Blueprint $t) => $t->dropColumn('pack_content'));
        Schema::table('bulk_splits', fn (Blueprint $t) => $t->dropColumn(['pack_size', 'pack_unit']));
        Schema::table('products', fn (Blueprint $t) => $t->dropColumn(['pack_size', 'pack_unit']));
    }
};
