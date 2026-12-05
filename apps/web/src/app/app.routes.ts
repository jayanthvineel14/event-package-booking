import type { Routes } from '@angular/router';
import { adminGuard, signedInGuard } from './core/auth.guards';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'book' },
  {
    path: 'sign-in',
    title: 'Sign in | Night Race Packages',
    loadComponent: () => import('./sign-in/sign-in.page').then((m) => m.SignInPage),
  },
  {
    path: 'book',
    title: 'Build your package | Night Race Packages',
    canActivate: [signedInGuard],
    loadComponent: () => import('./builder/builder.page').then((m) => m.BuilderPage),
  },
  {
    path: 'admin',
    title: 'Inventory | Night Race Packages',
    canActivate: [adminGuard],
    loadComponent: () => import('./admin/admin-inventory.page').then((m) => m.AdminInventoryPage),
  },
  { path: '**', redirectTo: 'book' },
];
