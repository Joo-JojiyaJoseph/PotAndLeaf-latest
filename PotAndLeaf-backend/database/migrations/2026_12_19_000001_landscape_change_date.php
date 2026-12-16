<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** A change recorded from the daily work sheet belongs to that sheet's day. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('landscape_project_changes', function (Blueprint $t) {
            $t->date('changed_on')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('landscape_project_changes', function (Blueprint $t) {
            $t->dropColumn('changed_on');
        });
    }
};
