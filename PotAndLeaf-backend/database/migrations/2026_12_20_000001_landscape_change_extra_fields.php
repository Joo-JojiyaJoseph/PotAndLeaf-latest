<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Custom label/value fields on a recorded change. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('landscape_project_changes', function (Blueprint $t) {
            $t->json('extra')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('landscape_project_changes', function (Blueprint $t) {
            $t->dropColumn('extra');
        });
    }
};
