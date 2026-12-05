import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AuthService } from './auth.service';

export const signedInGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.token() ? true : inject(Router).createUrlTree(['/sign-in']);
};

export const adminGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  if (!auth.token()) {
    return inject(Router).createUrlTree(['/sign-in']);
  }
  return auth.isAdmin() ? true : inject(Router).createUrlTree(['/book']);
};
