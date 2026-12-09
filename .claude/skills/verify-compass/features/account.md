# Account

A visitor creates an account with an email and a password, is signed in by an `HttpOnly` session cookie, can sign out and back in, and is returned to the guarded page they first asked for.

## Sub-features

- `account-register` creates an account and signs it in.
- `account-register-invalid` refuses a short password with a message under the field.
- `account-sign-out` ends the session and removes the cookie.
- `account-sign-in` signs an existing account in.
- `account-sign-in-wrong` refuses wrong credentials with one message that does not say which was wrong.
- `account-return-to` sends a signed-out visitor to sign in and then on to the page they asked for.

## How to get to it (user POV)

- Choose `Register` or `Sign in` in the site navigation while signed out.
- Open any `/projections` address while signed out, which redirects to `/login`.
- Choose `Create an account` on the sign-in page, or `Sign in` on the register page.
- Choose `Sign out` in the site navigation while signed in.

## Driving it with verify

Preconditions:

- `verify doctor` reports `healthy`.
- The browser is signed out: the navigation shows `Sign in` and `Register`.
- For `account-register`, the test account does not exist yet in this run.

- **Open register.** Run `verify browser goto /` and `verify browser click --role link --name Register`. The address is `/register` and a form named `Create an account` shows.
- **Short password.** Run `verify browser fill --label Email --value @email`, `verify browser fill --label Password --value short` and `verify browser click --role button --name Register`. `verify browser text --role alert` prints `Passwords must be at least 8 characters.` and the address stays `/register`.
- **Register.** Run `verify browser fill --label Password --value @password` and `verify browser click --role button --name Register`, then `verify browser wait --role button --name "Sign out"`. The address is `/` and the navigation shows `My projections` and `Sign out`.
- **Cookie.** Run `verify browser cookies`. It prints one cookie, `compass_auth`, with `"httpOnly":true` and `"sameSite":"Lax"`.
- **Stored account.** Run `verify db 'select count(*) from "AspNetUsers"'`. The count is `1`.
- **Sign out.** Run `verify browser click --role button --name "Sign out"` and `verify browser wait --role link --name "Sign in"`. `verify browser cookies` prints `[]`.
- **Guarded page.** Run `verify browser goto /projections` and `verify browser wait --role heading --name "Sign in"`. The address is `/login`.
- **Wrong password.** Run `verify browser fill --label Email --value @email`, `verify browser fill --label Password --value wrong-password` and `verify browser click --role button --name "Sign in"`. `verify browser text --role alert` prints `Invalid email or password.`
- **Sign in and return.** Run `verify browser fill --label Password --value @password` and `verify browser click --role button --name "Sign in"`, then `verify browser wait --role heading --name "My projections"`. The address is `/projections`, the page first asked for.
- **Proof.** Run `verify browser snapshot --path account/signed-in.aria.txt` and `verify browser screenshot --path account/signed-in.png`.

## Gotchas

- Signing out while on a `/projections` page lands on `/login`, not `/`, because that page is guarded.
- Registering from a guarded page's redirect returns to that page instead of `/`. Start from `/` when asserting the address after `Register`.
- The cookie's `secure` is `false` here because the stack is plain HTTP. That says nothing about production.
- The password is kept out of the output and the log: `@password` is logged as typed, `value` refuses password fields, and `snapshot` hides their values. Do not put a real value in `--value`; it would be logged as typed.
- Registering the same email twice in one run was not driven when this map was seeded. Its message is unrecorded.
