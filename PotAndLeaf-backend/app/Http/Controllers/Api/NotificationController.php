<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AccessRequest;
use App\Support\Api\ApiResponse;
use App\Support\Rbac\AccessRequestTables;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Notifications page and bell. The items are worked out from live data (stock checks waiting for
 * you, access requests waiting for you, answers to your own requests); what is saved per person is
 * only whether they have read or deleted each one.
 */
class NotificationController extends Controller
{
    use ApiResponse;

    /** GET /notifications?filter=all|unread|read&limit= */
    public function index(Request $request): JsonResponse
    {
        $items = $this->items($request);
        $states = $this->states($request);

        $items = $items->reject(fn ($i) => ! empty($states[$i['key']]?->deleted_at))
            ->map(function ($i) use ($states) {
                $i['read'] = ! empty($states[$i['key']]?->read_at);

                return $i;
            })->values();

        $unread = $items->where('read', false)->count();
        $filter = $request->query('filter', 'all');
        if ($filter === 'unread') {
            $items = $items->where('read', false)->values();
        } elseif ($filter === 'read') {
            $items = $items->where('read', true)->values();
        }
        if ($limit = (int) $request->query('limit')) {
            $items = $items->take($limit)->values();
        }

        return $this->ok(['items' => $items, 'unread_count' => $unread]);
    }

    /** POST /notifications/read  {keys:[...]} or {all:true} */
    public function markRead(Request $request): JsonResponse
    {
        $this->setState($request, 'read_at', now());

        return $this->message('Marked as read.');
    }

    /** POST /notifications/unread  {keys:[...]} */
    public function markUnread(Request $request): JsonResponse
    {
        $this->setState($request, 'read_at', null);

        return $this->message('Marked as unread.');
    }

    /** DELETE /notifications  {keys:[...]} or {all_read:true} or {all:true} */
    public function destroy(Request $request): JsonResponse
    {
        $this->setState($request, 'deleted_at', now());

        return $this->message('Deleted.');
    }

    private function setState(Request $request, string $column, $value): void
    {
        abort_unless(Schema::hasTable('notification_states'), 503, 'Run "php artisan migrate" to turn on notifications.');
        $data = $request->validate([
            'keys'     => ['sometimes', 'array', 'max:200'],
            'keys.*'   => ['string', 'max:120'],
            'all'      => ['sometimes', 'boolean'],
            'all_read' => ['sometimes', 'boolean'],
        ]);
        $userId = $request->user()->id;
        $states = $this->states($request);

        if (! empty($data['all'])) {
            $keys = $this->items($request)->pluck('key')->all();
        } elseif (! empty($data['all_read'])) {
            $keys = $this->items($request)->pluck('key')
                ->filter(fn ($k) => ! empty($states[$k]?->read_at))->values()->all();
        } else {
            $keys = $data['keys'] ?? [];
        }
        // Only keys that are really this person's notifications can be changed.
        $own = $this->items($request)->pluck('key')->all();
        foreach (array_intersect($keys, $own) as $key) {
            $row = DB::table('notification_states')->where(['user_id' => $userId, 'key' => $key])->first();
            if ($row) {
                DB::table('notification_states')->where('id', $row->id)->update([$column => $value, 'updated_at' => now()]);
            } else {
                DB::table('notification_states')->insert(['user_id' => $userId, 'key' => $key, $column => $value, 'created_at' => now(), 'updated_at' => now()]);
            }
        }
    }

    /** @return array<string, object> */
    private function states(Request $request): array
    {
        if (! Schema::hasTable('notification_states')) {
            return [];
        }

        return DB::table('notification_states')->where('user_id', $request->user()->id)->get()->keyBy('key')->all();
    }

    /** @return \Illuminate\Support\Collection<int, array<string, mixed>> newest first */
    private function items(Request $request)
    {
        $user = $request->user();
        $company = $request->attributes->get('company');
        $out = collect();

        foreach (app(AccessRequestController::class)->stockCountNotices($request) as $v) {
            $out->push([
                'key'        => 'stock:'.$v['id'],
                'type'       => 'stock',
                'title'      => $v['is_quick'] ? 'Stock was corrected while billing' : 'Stock count needs checking',
                'body'       => ($v['is_quick'] ? 'Correction ' : 'Stock count ').$v['count_no'].' changed the stock of '.$v['changed'].' item'.($v['changed'] === 1 ? '' : 's')
                    .($user->is_super_admin && $v['company_name'] ? ' at '.$v['company_name'] : '').'. Please check it and click Verify.',
                'link'       => '/stock-verifications/'.$v['id'].($user->is_super_admin && $v['company_id'] ? '?company_id='.$v['company_id'] : ''),
                'created_at' => $v['applied_at'],
            ]);
        }

        if (AccessRequestTables::ready() && $company) {
            $isApprover = $user->is_super_admin || $user->hasPermission('users.update', $company->id);
            if ($isApprover) {
                AccessRequest::query()->with('user:id,name')
                    ->when(! $user->is_super_admin, fn ($q) => $q->where('company_id', $company->id))
                    ->where('status', 'pending')->where('user_id', '!=', $user->id)
                    ->latest()->limit(30)->get()->each(function ($r) use ($out) {
                        $n = count($r->permissions ?? []);
                        $out->push([
                            'key'        => 'access_waiting:'.$r->id,
                            'type'       => 'access_waiting',
                            'title'      => 'Access request waiting',
                            'body'       => ($r->user?->name ?? 'Someone').' asked for '.$n.' permission'.($n === 1 ? '' : 's').'. Approve or reject it.',
                            'link'       => '/access-requests',
                            'created_at' => optional($r->created_at)->toIso8601String(),
                        ]);
                    });
            }

            AccessRequest::query()->with('decider:id,name')
                ->where('company_id', $company->id)->where('user_id', $user->id)
                ->whereIn('status', ['approved', 'rejected'])->where('decided_at', '>=', now()->subDays(30))
                ->latest('decided_at')->limit(30)->get()->each(function ($r) use ($out) {
                    $out->push([
                        'key'        => 'access_answer:'.$r->id,
                        'type'       => 'access_answer',
                        'status'     => $r->status,
                        'title'      => 'Your access request was '.$r->status,
                        'body'       => ($r->decider?->name ? 'By '.$r->decider->name.'. ' : '').($r->status === 'approved' ? 'You can use it now.' : '').($r->decision_note ? ' “'.$r->decision_note.'”' : ''),
                        'link'       => '/request-access',
                        'created_at' => optional($r->decided_at)->toIso8601String(),
                    ]);
                });
        }

        return $out->sortByDesc('created_at')->values();
    }
}
