<?php

namespace App\Http\Middleware;

use App\Models\Company;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The SPA sends the active company as an "X-Company-Id" header. This verifies
 * the authenticated user belongs to that company, then exposes it two ways:
 *
 *   - request()->attributes->get('company')      — for API controllers
 *   - the "current_company" route parameter        — so form requests /
 *     resources that resolve the current company keep working.
 *
 * Super-admins may pass ?company_id=all or ?company_id={id} on GET list/read
 * calls without changing the X-Company-Id header (used for writes).
 */
class ResolveApiCompany
{
    public function handle(Request $request, Closure $next): Response
    {
        $companyId = $request->header('X-Company-Id');

        if (! $companyId) {
            return response()->json(['message' => 'Select a company (X-Company-Id header is required).'], 422);
        }

        $company = Company::find($companyId);

        $isMember = $request->user()->is_super_admin
            || $request->user()->companies()->whereKey($company?->id)->exists();

        if (! $company || ! $isMember) {
            return response()->json(['message' => 'You do not have access to this company.'], 403);
        }

        if (! $company->is_active && ! $request->isMethod('GET')) {
            return response()->json([
                'message' => 'This company is inactive. Historical records can still be viewed, but new changes are not allowed.',
            ], 422);
        }

        $request->attributes->set('company', $company);
        $request->route()?->setParameter('current_company', $company);

        $listCompanyId = $company->id;

        if ($request->isMethod('GET') && $request->user()->is_super_admin) {
            $param = $request->query('company_id');

            // Lists for a form (suppliers, products, staff… to pick from) belong to the
            // company chosen in that form (the X-Company-Id header), never all companies.
            $isFormList = str_ends_with($request->path(), '/form-data') || str_ends_with($request->path(), '/options')
                || str_ends_with($request->path(), '/request-data');
            if ($isFormList && ($param === null || $param === '')) {
                $listCompanyId = $company->id;
            } elseif ($param === 'all' || $param === null || $param === '') {
                $listCompanyId = null;
            } elseif (filled($param)) {
                $target = Company::query()->whereKey($param)->first();
                if (! $target) {
                    return response()->json(['message' => 'Company not found.'], 404);
                }
                $listCompanyId = $target->id;
            }
        } elseif ($request->filled('company_id') && ! $request->user()->is_super_admin) {
            // Non-super-admins cannot filter across companies via query param.
            if ((string) $request->query('company_id') !== (string) $company->id) {
                return response()->json(['message' => 'You do not have access to this company.'], 403);
            }
        }

        $request->attributes->set('list_company_id', $listCompanyId);

        // A person based at one branch or godown only ever sees that location's data: every list, report and
        // book reads ?location_id=, so it is fixed to theirs here whatever the screen asked for.
        if (! $request->user()->is_super_admin) {
            $own = $request->user()->locationIdFor($company->id);
            if ($own) {
                if ($request->isMethod('GET')) {
                    $request->query->set('location_id', $own);
                } elseif (! $request->is('api/users', 'api/users/*', 'api/locations', 'api/locations/*')) {
                    // New and changed records of a branch person always belong to their own branch,
                    // whatever the form (or a hand-made request) said. Who works where (users) is the exception.
                    $request->merge(['location_id' => $own]);
                }
            }
        }

        return $next($request);
    }
}
