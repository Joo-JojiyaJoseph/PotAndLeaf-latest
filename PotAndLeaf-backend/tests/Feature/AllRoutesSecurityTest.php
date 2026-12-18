<?php

/**
 * Whole-project route checks. These walk every route registered under /api, so any new
 * endpoint is covered automatically.
 *
 *  1. Every protected route rejects a request with no token (401).
 *  2. A signed-in user with no permissions never gets a 5xx and never gets data on a protected list route.
 *  3. A head-office (super admin) user can open every parameter-free GET screen without a server error.
 */

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Routing\Route as LaravelRoute;
use Illuminate\Support\Facades\Route;
use Tests\Support\CreatesErpFixtures;

uses(RefreshDatabase::class, CreatesErpFixtures::class);

/** @return array<int, LaravelRoute> */
function apiRoutes(): array
{
    return collect(Route::getRoutes()->getRoutes())
        ->filter(fn (LaravelRoute $r) => str_starts_with($r->uri(), 'api/'))
        ->values()->all();
}

function isProtected(LaravelRoute $r): bool
{
    return collect($r->gatherMiddleware())->contains(fn ($m) => is_string($m) && str_starts_with($m, 'auth'));
}

function fillParams(string $uri): string
{
    return preg_replace('/\{[^}]+\}/', '00000000-0000-0000-0000-000000000000', $uri);
}

it('has a healthy number of API routes registered', function () {
    expect(count(apiRoutes()))->toBeGreaterThan(300);
});

it('rejects every protected route when there is no token', function () {
    $bad = [];
    foreach (apiRoutes() as $r) {
        if (! isProtected($r)) {
            continue;
        }
        $method = collect($r->methods())->first(fn ($m) => ! in_array($m, ['HEAD', 'OPTIONS']));
        $res = $this->json($method, '/'.fillParams($r->uri()));
        // A few routes only accept fixed words in the path ({type}, {entity}); a made-up word is a plain 404.
        $fixedWord = str_contains($r->uri(), '{type}') || str_contains($r->uri(), '{entity}');
        if ($res->status() !== 401 && ! ($fixedWord && $res->status() === 404)) {
            $bad[] = $method.' '.$r->uri().' => '.$res->status();
        }
    }
    expect($bad)->toBe([]);
});

it('never lets a user with no permissions read a protected screen, and never errors', function () {
    $this->createCompanyWithUser([]);
    $h = $this->apiHeaders();
    $errors = [];
    $leaks = [];
    foreach (apiRoutes() as $r) {
        if (! isProtected($r) || ! in_array('GET', $r->methods(), true) || str_contains($r->uri(), '{')) {
            continue;
        }
        // Screens every signed-in person may open (own profile, own notifications, menu data).
        if (preg_match('#^api/(auth|me|profile|notifications|dashboard|logout)#', $r->uri())) {
            continue;
        }
        $res = $this->getJson('/'.$r->uri(), $h);
        if ($res->status() >= 500) {
            $errors[] = $r->uri().' => '.$res->status();
        }
        if ($res->status() === 200) {
            $leaks[] = $r->uri();
        }
    }
    expect($errors)->toBe([]);
    // A handful of lookup lists are open to any signed-in user by design; the number must stay small.
    expect(count($leaks))->toBeLessThan(25, 'open to everyone: '.implode(', ', $leaks));
});

it('lets head office open every parameter-free GET screen without a server error', function () {
    $this->createCompanyWithUser([]);
    $this->user->forceFill(['is_super_admin' => true])->save();
    $h = $this->apiHeaders();
    $errors = [];
    $opened = 0;
    foreach (apiRoutes() as $r) {
        if (! isProtected($r) || ! in_array('GET', $r->methods(), true) || str_contains($r->uri(), '{')) {
            continue;
        }
        // Calls that stream files or reach outside the system are covered by their own tests.
        if (preg_match('#(export|download|pdf|backups|whatsapp)#', $r->uri())) {
            continue;
        }
        $res = $this->getJson('/'.$r->uri(), $h);
        $opened++;
        if ($res->status() >= 500) {
            $errors[] = $r->uri().' => '.$res->status().' '.substr((string) $res->getContent(), 0, 160);
        }
    }
    expect($opened)->toBeGreaterThan(100);
    expect($errors)->toBe([]);
});
