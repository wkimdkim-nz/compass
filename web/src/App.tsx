import { Link, Outlet, Route, Routes } from "react-router";
import { useGetMeQuery, useLogoutMutation } from "./features/auth/authApi";
import { LoginPage } from "./features/auth/LoginPage";
import { ProtectedRoute } from "./features/auth/ProtectedRoute";
import { RegisterPage } from "./features/auth/RegisterPage";
import { GuidePage } from "./features/guide/GuidePage";
import { LandingPage } from "./features/landing/LandingPage";
import { AiSuggestionStubPagePrototype } from "./features/projection/AiSuggestionStubPagePrototype";
import { CalculatorPage } from "./features/projection/CalculatorPage";
import { ProjectionsPage } from "./features/projection/ProjectionsPage";
import { Disclaimer } from "./app/Disclaimer";
import { CALCULATOR_ROUTE, PROJECTIONS_PATH } from "./app/paths";
import { Toaster } from "./app/Toaster";

function Layout() {
  const { data: me } = useGetMeQuery();
  const [logout] = useLogoutMutation();

  return (
    <div className="page">
      <div className="sheet">
        <header className="masthead">
          <Link to="/" className="brand">
            Compass
          </Link>
          <nav aria-label="Site">
            <Link to="/guide">Guide</Link>
            {me ? (
              <>
                <Link to={PROJECTIONS_PATH}>My projections</Link>
                <button type="button" className="link" onClick={() => logout()}>
                  Sign out
                </button>
              </>
            ) : (
              <>
                <Link to="/login">Sign in</Link>
                <Link to="/register">Register</Link>
              </>
            )}
          </nav>
        </header>
        <Outlet />
      </div>
      {/*
        In the layout, not a page: a toast shown before a route change is still there after it.
        Before the footer, because the toast sticks to the window's foot only until it meets it.
      */}
      <Toaster />
      <footer className="footer">
        <div className="sheet">
          <Disclaimer as="footer" />
          <p>Fundamentals: SEC EDGAR. Quotes: Finnhub.</p>
        </div>
      </footer>
    </div>
  );
}

/** The route table. `main.tsx` wraps it in a browser router; the tests in a memory router. */
export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/" element={<LandingPage />} />
        <Route path="/guide" element={<GuidePage />} />
        {/* PROTOTYPE (issue 124): the calculator form over stub data, viewable with no sign-in and no API. */}
        <Route path="/prototype/ai-suggestion" element={<AiSuggestionStubPagePrototype />} />
        <Route element={<ProtectedRoute />}>
          <Route path={PROJECTIONS_PATH} element={<ProjectionsPage />} />
          <Route path={CALCULATOR_ROUTE} element={<CalculatorPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
