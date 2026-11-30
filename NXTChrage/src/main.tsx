import ChargeHome from "./ChargeHome";
import SecureAccessDashboard, {
  VerificationBadge,
} from "./SecureAccessDashboard";
import {
  ArrivalCheckInModal,
  ConfirmDialog,
  ReportModal,
} from "./SecurityModals";
import {
  BookingProtectionModal,
  ChargerSafetyModal,
  DisputeWizardModal,
} from "./DamageProtectionModals";
import {
  AdminDisputesWorkspace,
  MyDisputesView,
} from "./DisputesDashboard";
import {
  AccountSecurityModal,
  AvailabilityScheduleModal,
  BookingReviewModal,
  DemoCheckoutModal,
  PasswordRecoveryModal,
} from "./HardeningPanels";
import { AdminOpsOverviewSection } from "./AdminOpsDashboard";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Zap,
  Search,
  ArrowUpRight,
  ArrowRight,
  MapPin,
  Sun,
  Plug,
  Clock,
  Leaf,
  LayoutDashboard,
  CalendarDays,
  Calendar,
  CreditCard,
  KeyRound,
  Star,
  Home,
  ShieldCheck,
  Bell,
  LogOut,
  Plus,
  X,
  Check,
  ChevronRight,
  SlidersHorizontal,
  Car,
  Map as MapIcon,
  List,
  Activity,
  Wallet,
  Menu,
  User as UserIcon,
  Lock,
  Flag,
  Ban,
  RefreshCw,
  Camera,
  CheckCircle2,
  AlertTriangle,
  Scale,
} from "lucide-react";
import { MapContainer, TileLayer, CircleMarker, Popup } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import "./style.css";
import "./ui.css";
import type {
  User,
  Charger,
  Vehicle,
  Booking,
  HostBooking,
  SecurityDashboardData,
  SafetyReport,
  Dispute,
} from "./types";

async function api<T = any>(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const r = await fetch("/api" + url, {
    method,
    headers: { "Content-Type": "application/json", "X-Voltghar": "1" },
    credentials: "same-origin",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "Request failed.");
  return data;
}

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);

const date = (value: string) =>
  new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

const LOCATION_LABELS: Record<string, string> = {
  outdoor_driveway: "Outdoor driveway",
  dedicated_parking: "Dedicated parking space",
  separate_garage: "Separate-access garage",
  housing_society: "Housing society parking",
  commercial_parking: "Commercial parking area",
};

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const maxDim = 720;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Image processor unavailable."));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function App() {
  const [user, setUser] = useState<User | null>(null),
    [page, setPage] = useState("discover"),
    [chargers, setChargers] = useState<Charger[]>([]),
    [vehicles, setVehicles] = useState<Vehicle[]>([]),
    [bookings, setBookings] = useState<Booking[]>([]),
    [hostChargers, setHostChargers] = useState<Charger[]>([]),
    [hostBookings, setHostBookings] = useState<HostBooking[]>([]),
    [adminChargers, setAdminChargers] = useState<Charger[]>([]),
    [adminVerifications, setAdminVerifications] = useState<{
      identities: any[];
      vehicles: any[];
    }>({ identities: [], vehicles: [] }),
    [adminReports, setAdminReports] = useState<SafetyReport[]>([]),
    [audit, setAudit] = useState<any[]>([]),
    [notifications, setNotifications] = useState<any[]>([]),
    [impact, setImpact] = useState<any>(null),
    [securityDashboard, setSecurityDashboard] =
      useState<SecurityDashboardData | null>(null),
    [disputes, setDisputes] = useState<Dispute[]>([]);

  const [modal, setModal] = useState<
    "login" | "register" | "vehicle" | "charger" | null
  >(null),
    [selected, setSelected] = useState<Charger | null>(null),
    [query, setQuery] = useState(""),
    [solarOnly, setSolarOnly] = useState(false),
    [maxPrice, setMaxPrice] = useState(2500),
    [view, setView] = useState("list"),
    [toast, setToast] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [navOpen, setNavOpen] = useState(false);

  const [slots, setSlots] = useState<any[]>([]),
    [slotError, setSlotError] = useState("");
  const [authMode, setAuthMode] = useState("driver");
  const [authRole, setAuthRole] = useState<"user" | "admin">("user");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [arrival, setArrival] = useState(""),
    [departure, setDeparture] = useState(""),
    [chosenVehicle, setChosenVehicle] = useState("");

  // Secure Access UI states
  const [manualVehicleException, setManualVehicleException] = useState(false);
  const [chargerPhotos, setChargerPhotos] = useState<string[]>([]);
  const [checkInBooking, setCheckInBooking] = useState<HostBooking | null>(
    null,
  );
  const [reportDefaults, setReportDefaults] = useState<{
    booking_id?: string;
    reported_user_id?: string;
    category?: string;
  } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [protectionBookingId, setProtectionBookingId] = useState<string | null>(
    null,
  );
  const [safetyCharger, setSafetyCharger] = useState<Charger | null>(null);
  const [accountSecOpen, setAccountSecOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [scheduleCharger, setScheduleCharger] = useState<Charger | null>(null);
  const [checkoutBookingId, setCheckoutBookingId] = useState<string | null>(null);
  const [reviewTarget, setReviewTarget] = useState<{
    bookingId: string;
    role: "driver" | "host";
    label: string;
  } | null>(null);
  const [prioritySort, setPrioritySort] = useState<"price" | "solar" | "available">("price");
  const [notifCategory, setNotifCategory] = useState("all");
  const [auditSearch, setAuditSearch] = useState("");
  const [disputeWizard, setDisputeWizard] = useState<{
    open: boolean;
    bookingId: string;
    chargerLabel: string;
    presetCategory?: string;
  }>({ open: false, bookingId: "", chargerLabel: "" });
  const [confirmCfg, setConfirmCfg] = useState<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    withReason?: boolean;
    reasonPlaceholder?: string;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);

  const reservationHours =
    Math.max(
      0,
      (Date.parse(departure + ":00+05:30") -
        Date.parse(arrival + ":00+05:30")) /
        3600000,
    ) || 0;
  const compatibleVehicle =
    vehicles.find(
      (v) => v.id === chosenVehicle && v.verification_status === "verified",
    ) ||
    vehicles.find(
      (v) =>
        v.connector === selected?.connector &&
        v.verification_status === "verified",
    ) ||
    vehicles.find((v) => v.connector === selected?.connector);
  const estimatedKwh = selected
    ? reservationHours *
      Math.min(selected.kw, compatibleVehicle?.max_kw || selected.kw)
    : 0;

  async function refresh(u = user) {
    setChargers(await api("/chargers"));
    if (u) {
      const [v, b, n, i, sec, disp] = await Promise.all([
        api("/vehicles"),
        api("/bookings"),
        api("/notifications"),
        api("/impact"),
        api("/security/dashboard"),
        api("/disputes"),
      ]);
      setVehicles(v);
      setBookings(b);
      setNotifications(n);
      setImpact(i);
      setSecurityDashboard(sec);
      setDisputes(disp);
      if (u.role === "host" || u.role === "admin") {
        const [c, h] = await Promise.all([
          api("/host/chargers"),
          api("/host/bookings"),
        ]);
        setHostChargers(c);
        setHostBookings(h);
      }
      if (u.role === "admin") {
        const [ac, av, ar, au] = await Promise.all([
          api("/admin/chargers"),
          api("/admin/verifications"),
          api("/admin/reports"),
          api("/admin/audit"),
        ]);
        setAdminChargers(ac);
        setAdminVerifications(av);
        setAdminReports(ar);
        setAudit(au);
      }
    }
  }

  useEffect(() => {
    (async () => {
      try {
        const { user: u } = await api("/me");
        setUser(u);
        await refresh(u);
      } catch (e: any) {
        setError(e.message);
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  useEffect(() => {
    const events = new EventSource("/api/updates");
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => refresh(user).catch(() => {}), 300);
    };
    events.onmessage = update;
    events.onopen = update;
    return () => {
      clearTimeout(timer);
      events.close();
    };
  }, [user]);

  useEffect(() => {
    if (!modal && !selected) return;
    const previous = document.activeElement as HTMLElement;
    const dialog = document.querySelector<HTMLElement>("[role=dialog]");
    const focusables = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input,select,textarea,[href]",
        ) || [],
      );
    focusables()[0]?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        setModal(null);
        setSelected(null);
        setError("");
      }
      if (e.key === "Tab") {
        const nodes = focusables(),
          first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [modal, selected]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    setSlots([]);
    setSlotError("");
    if (selected) {
      let active = true;
      api("/chargers/" + selected.id + "/slots")
        .then((x) => {
          if (active) setSlots(x);
        })
        .catch((e) => {
          if (active) setSlotError(e.message);
        });
      return () => {
        active = false;
      };
    }
  }, [selected]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  function go(p: string) {
    setError("");
    setPage(p);
    setNavOpen(false);
    if (!user && p !== "discover") setModal("login");
  }

  function openBooking(c: Charger) {
    setError("");
    if (!user) {
      setModal("login");
      return;
    }
    setArrival("");
    setDeparture("");
    setChosenVehicle("");
    setSelected(c);
  }

  function openModal(m: typeof modal, role: "user" | "admin" = "user") {
    setError("");
    setAuthRole(role);
    if (m === "vehicle") setManualVehicleException(false);
    if (m === "charger") setChargerPhotos([]);
    if (role === "admin") {
      setLoginEmail("admin@nxtcharge.com");
      setLoginPassword("AdminPassword123!");
    } else {
      setLoginEmail("");
      setLoginPassword("");
    }
    setModal(m);
  }

  const isDriverFullyVerified = Boolean(
    securityDashboard?.identity?.status === "verified" &&
      securityDashboard?.identity?.mobile_verified === 1,
  );

  const filtered = chargers
    .filter(
      (c) =>
        (c.name + " " + c.area).toLowerCase().includes(query.toLowerCase()) &&
        (!solarOnly || c.solar) &&
        c.price <= maxPrice,
    )
    .sort((a, b) => {
      if (prioritySort === "solar") {
        return (
          (b.solar_estimate?.estimatedSolarSharePct || 0) -
            (a.solar_estimate?.estimatedSolarSharePct || 0) || a.price - b.price
        );
      }
      if (prioritySort === "available") {
        return (
          (a.availability_state === "available" ? 0 : 1) -
            (b.availability_state === "available" ? 0 : 1) || a.price - b.price
        );
      }
      return a.price - b.price;
    });

  const unreadCount = notifications.filter((n) => !n.read_at).length;

  const nav = [
    ["discover", "Discover chargers", Search],
    ["bookings", "My bookings", CalendarDays],
    ["disputes", "My Disputes", Scale],
    ["garage", "My garage", Car],
    ["security", "Secure Access", ShieldCheck],
    ["impact", "Energy insights", Leaf],
  ] as const;

  const current =
    bookings.find((b) => b.status === "charging") ||
    bookings.find(
      (b) => b.status === "confirmed" && Date.parse(b.end_at) > Date.now(),
    );

  const title = (
    {
      discover: "Discover",
      bookings: "My bookings",
      disputes: "My Disputes",
      garage: "My garage",
      security: "Secure Access",
      impact: "Energy insights",
      host: "Host workspace",
      admin: "Network operations",
      notifications: "Notifications",
    } as Record<string, string>
  )[page];

  const formData = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    return Object.fromEntries(new FormData(e.currentTarget));
  };

  const pendingHostCount = hostBookings.filter(
    (b) => b.status === "pending_approval",
  ).length;

  return (
    <div className={"app " + (page === "discover" ? "discovery" : "")}>
      <aside className={"sidebar " + (navOpen ? "open" : "")}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            go("discover");
          }}
        >
          <span className="brand-icon">
            <Zap size={22} fill="currentColor" />
          </span>
          NXTCharge<span className="brand-dot">.</span>
        </a>
        <div className="workspace-label">YOUR NEIGHBORHOOD NETWORK</div>
        <nav>
          {nav.map(([id, label, Icon]) => (
            <button
              key={id}
              className={page === id ? "active" : ""}
              onClick={() => go(id)}
            >
              <Icon size={19} />
              {label}
              {id === "discover" && (
                <span className="nav-count">{chargers.length}</span>
              )}
              {id === "security" && user && (
                <span
                  className={`nav-count ${isDriverFullyVerified ? "sec-dot-ok" : "sec-dot-warn"}`}
                  title={
                    isDriverFullyVerified
                      ? "Verified"
                      : "Verification incomplete"
                  }
                >
                  {isDriverFullyVerified ? "✓" : "!"}
                </span>
              )}
            </button>
          ))}
          {user && ["host", "admin"].includes(user.role) && (
            <>
              <div className="nav-divider" />
              <button
                className={page === "host" ? "active" : ""}
                onClick={() => go("host")}
              >
                <Home size={19} />
                Host workspace
                {pendingHostCount > 0 && (
                  <span className="nav-count">{pendingHostCount}</span>
                )}
              </button>
            </>
          )}
          {user?.role === "admin" && (
            <button
              className={page === "admin" ? "active" : ""}
              onClick={() => go("admin")}
            >
              <ShieldCheck size={19} />
              Administration
            </button>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="host-promo">
            <span className="promo-icon">
              <Plug size={22} />
            </span>
            <h3>
              A little space.
              <br />A bigger change.
            </h3>
            <p>Put your charger to work for your neighborhood.</p>
            <button
              onClick={() =>
                user
                  ? user.role === "driver"
                    ? setToast(
                        "Create a separate host account to register charging locations.",
                      )
                    : go("host")
                  : (setAuthMode("host"), openModal("register"))
              }
            >
              Become a host <ArrowUpRight size={17} />
            </button>
          </div>
          <div className="network-status">
            <span /> Community powered. Solar aware.
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header>
          <div className="header-left">
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              onClick={() => setNavOpen(!navOpen)}
            >
              <Menu size={20} />
            </button>
            <span className="breadcrumb">
              Workspace <ChevronRight size={14} /> <strong>{title}</strong>
            </span>
          </div>
          <div className="header-right">
            <span className="city">
              <MapPin size={15} /> India
            </span>
            <button
              className="icon-button notification-button"
              aria-label="Notifications"
              onClick={() => go("notifications")}
            >
              <Bell size={19} />
              {unreadCount > 0 && <i />}
            </button>
            {user && (
              <button
                className="icon-button"
                aria-label="Account and session security"
                title="Account, Email & Device Sessions"
                onClick={() => setAccountSecOpen(true)}
              >
                <KeyRound size={17} />
              </button>
            )}
            {user ? (
              <button
                className="profile"
                title="Sign out"
                onClick={() =>
                  act(async () => {
                    await api("/auth/logout", "POST");
                    setUser(null);
                    setBookings([]);
                    setVehicles([]);
                    setNotifications([]);
                    setSecurityDashboard(null);
                    setPage("discover");
                    setToast("Signed out.");
                  })
                }
              >
                <span className="avatar">
                  {user.name
                    .split(" ")
                    .map((n) => n[0])
                    .slice(0, 2)
                    .join("")}
                </span>
                <span>
                  {user.name.split(" ")[0]}
                  <small>{user.role}</small>
                </span>
                <LogOut size={15} />
              </button>
            ) : (
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <button
                  className="button small secondary admin-nav-btn"
                  onClick={() => openModal("login", "admin")}
                  title="Administrator Portal"
                >
                  <ShieldCheck size={14} /> Admin
                </button>
                <button
                  className="button small"
                  onClick={() => openModal("login", "user")}
                >
                  Sign in <ArrowRight size={15} />
                </button>
              </div>
            )}
          </div>
        </header>
        <main>
          {error && !modal && !selected && !reportOpen && !checkInBooking && !confirmCfg && (
            <div role="alert" className="error">
              {error}
              <button onClick={() => setError("")} aria-label="Dismiss error">
                <X size={16} />
              </button>
            </div>
          )}

          {page === "discover" && (
            <>
              <ChargeHome
                onHosts={(value) => {
                  setQuery(value);
                  setSolarOnly(false);
                  setMaxPrice(10000);
                }}
              />
              <section id="explore">
                <div className="section-heading">
                  <div>
                    <h2>Book a neighborhood charger</h2>
                    <p>
                      Reserve a verified residential spot. Exact addresses unlock
                      only after homeowner approval.
                    </p>
                  </div>
                  <div className="view-toggle">
                    <button
                      aria-label="List view"
                      className={view === "list" ? "selected" : ""}
                      onClick={() => setView("list")}
                    >
                      <List size={16} /> List
                    </button>
                    <button
                      aria-label="Map view"
                      className={view === "map" ? "selected" : ""}
                      onClick={() => setView("map")}
                    >
                      <MapIcon size={16} /> Map
                    </button>
                  </div>
                </div>
                <div className="filters">
                  <label className="search-box">
                    <Search size={19} />
                    <input
                      aria-label="Search neighborhood"
                      placeholder="Search a neighborhood or charger"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  <button
                    className={"filter-button " + (solarOnly ? "chosen" : "")}
                    onClick={() => setSolarOnly(!solarOnly)}
                  >
                    <Sun size={17} /> Solar hosts{" "}
                    {solarOnly && <Check size={15} />}
                  </button>
                  <label className="filter-price">
                    <SlidersHorizontal size={16} />
                    <select
                      aria-label="Maximum price"
                      value={maxPrice}
                      onChange={(e) => setMaxPrice(Number(e.target.value))}
                    >
                      <option value={2500}>Any price</option>
                      <option value={900}>Up to ₹9/kWh</option>
                      <option value={1200}>Up to ₹12/kWh</option>
                    </select>
                  </label>
                  <label className="filter-price">
                    <Sun size={16} />
                    <select
                      aria-label="Sort priority"
                      value={prioritySort}
                      onChange={(e) =>
                        setPrioritySort(
                          e.target.value as "price" | "solar" | "available",
                        )
                      }
                    >
                      <option value="price">Priority: Lowest price</option>
                      <option value="solar">
                        Priority: Highest estimated solar
                      </option>
                      <option value="available">
                        Priority: Available first
                      </option>
                    </select>
                  </label>
                </div>
                <div className="results-label">
                  <span>
                    {filtered.length} charging spots{" "}
                    <span className="muted">listed</span>
                  </span>
                  <span>Approximate locality only before approval</span>
                </div>
                {!loaded ? (
                  <div className="empty">Loading your neighborhood…</div>
                ) : !filtered.length ? (
                  <Empty
                    icon={Search}
                    title={
                      chargers.length
                        ? "No matching hosts"
                        : "No host listings yet"
                    }
                    text={
                      chargers.length
                        ? "Try another neighborhood or clear the filters."
                        : "Approved host locations will appear here."
                    }
                    action={() => {
                      if (chargers.length) {
                        setQuery("");
                        setSolarOnly(false);
                        setMaxPrice(10000);
                      } else if (
                        user?.role === "admin" ||
                        user?.role === "host"
                      )
                        openModal("charger");
                      else {
                        setAuthMode("host");
                        openModal("register");
                      }
                    }}
                    actionText={
                      chargers.length ? "Clear filters" : "List a charger"
                    }
                  />
                ) : view === "list" ? (
                  <div className="charger-grid">
                    {filtered.map((c, i) => {
                      const matchedVeh = vehicles.find(
                        (v) => v.connector === c.connector,
                      );
                      const hasVeh = vehicles.length > 0;
                      const compatText = !hasVeh
                        ? null
                        : matchedVeh
                          ? c.kw > matchedVeh.max_kw * 1.1
                            ? `Vehicle limited (${matchedVeh.max_kw} kW)`
                            : `Compatible (${matchedVeh.connector})`
                          : `Incompatible (${c.connector} required)`;
                      return (
                      <article className="charger-card" key={c.id}>
                        <div className={"charger-cover scene-" + (i % 3)}>
                          <div className="cover-scene">
                            <div className="mini-house">
                              <div className="mini-window" />
                              <div className="mini-door" />
                            </div>
                            <div className="mini-tree" />
                            <div className="mini-charger">
                              <Zap size={15} />
                            </div>
                            <div className="mini-road" />
                          </div>
                          <span className="cover-badge tag">
                            {c.solar ? (
                              <>
                                <Sun size={13} /> Solar ·{" "}
                                {c.solar_estimate?.estimatedSolarSharePct ?? 45}% est.
                              </>
                            ) : (
                              <>
                                <Plug size={13} />{" "}
                                {LOCATION_LABELS[c.location_type || ""] ||
                                  "Residential host"}
                              </>
                            )}
                          </span>
                          <span className="cover-power meta-chip">
                            {c.kw} kW
                          </span>
                        </div>
                        <div className="charger-content">
                          <div className="card-title-row">
                            <h3>{c.name}</h3>
                            {c.host_verified === 1 && (
                              <span
                                className="sec-badge sec-badge--green"
                                title="Host verified via Demo KYC"
                              >
                                <ShieldCheck size={12} /> Verified Host
                              </span>
                            )}
                          </div>
                          <p className="location">
                            <MapPin size={14} />
                            {c.area} (approximate)
                          </p>
                          <div className="charger-specs">
                            <span>
                              <Plug size={14} />
                              {c.connector}
                            </span>
                            <span>
                              <Clock size={14} />
                              {String(c.open_hour).padStart(2, "0")}:00–
                              {c.close_hour}:00
                            </span>
                            {typeof c.average_rating === "number" && (
                              <span>
                                <Star size={13} /> {c.average_rating} ({c.review_count})
                              </span>
                            )}
                          </div>
                          {compatText && (
                            <span
                              className={`sec-badge ${
                                matchedVeh
                                  ? c.kw > matchedVeh.max_kw * 1.1
                                    ? "sec-badge--amber"
                                    : "sec-badge--green"
                                  : "sec-badge--red"
                              }`}
                              style={{ marginBottom: 8, display: "inline-flex" }}
                            >
                              {compatText}
                            </span>
                          )}
                          <div className="card-footer">
                            <div>
                              <strong>{money(c.price)}</strong>
                              <span> / kWh</span>
                            </div>
                            <button onClick={() => openBooking(c)}>
                              View & book <ArrowUpRight size={16} />
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                    })}
                  </div>
                ) : (
                  <div className="map-wrap">
                    <MapContainer
                      center={[filtered[0].lat, filtered[0].lng]}
                      zoom={12}
                      scrollWheelZoom={false}
                      style={{ height: 470, width: "100%" }}
                    >
                      <TileLayer
                        attribution="&copy; OpenStreetMap contributors"
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      />
                      {filtered.map((c) => (
                        <CircleMarker
                          key={c.id}
                          center={[c.lat, c.lng]}
                          radius={13}
                          pathOptions={{
                            color: "#fff",
                            weight: 3,
                            fillColor: "#131311",
                            fillOpacity: 1,
                          }}
                        >
                          <Popup>
                            <strong>{c.name}</strong>
                            <p>
                              {c.area} · {money(c.price)}/kWh
                            </p>
                            <button
                              className="button small"
                              onClick={() => openBooking(c)}
                            >
                              View & book
                            </button>
                          </Popup>
                        </CircleMarker>
                      ))}
                    </MapContainer>
                    <p>
                      Approximate neighborhood locations only. Exact residential
                      addresses stay private until host approval and arrival
                      window unlock.
                    </p>
                  </div>
                )}
              </section>
            </>
          )}

          {page === "security" && (
            <>
              <PageHeading
                eyebrow="NXTCHARGE SECURE ACCESS"
                title="Trust, identity & safety."
                text="Verify your identity, manage vehicles, review access logs, and report safety concerns."
              />
              {!user ? (
                <SignIn onClick={() => openModal("login")} />
              ) : (
                <SecureAccessDashboard
                  user={user}
                  dashboard={securityDashboard}
                  loading={!loaded}
                  busy={busy}
                  api={api}
                  onRefresh={() => refresh()}
                  onNotify={(m) => setToast(m)}
                  onOpenAddVehicle={() => openModal("vehicle")}
                  onOpenReport={(defs) => {
                    setReportDefaults(defs || null);
                    setReportOpen(true);
                  }}
                  onConfirmAction={(cfg) =>
                    setConfirmCfg({
                      open: true,
                      ...cfg,
                      onConfirm: async () => {
                        await act(async () => {
                          await cfg.onConfirm();
                          setConfirmCfg(null);
                        });
                      },
                    })
                  }
                />
              )}
            </>
          )}

          {page === "bookings" && (
            <>
              <PageHeading
                eyebrow="CONTROLLED RESIDENTIAL ACCESS"
                title="Your charging, organized."
                text="Pending requests, confirmed residential visits, and arrival security status."
                action={
                  user
                    ? () =>
                        act(async () => {
                          await api("/demo/quickstart", "POST", {});
                          await refresh();
                          setToast(
                            "Demo bookings loaded! Try Pay / Receipt, Inspections & Monitor, and Raise Dispute.",
                          );
                        })
                    : undefined
                }
                actionText="Load demo bookings"
              />
              {current && (
                <div className="upcoming agenda-item">
                  <span className="metric-icon metric-icon--soft">
                    <Zap size={24} />
                  </span>
                  <div>
                    <small>
                      {current.status === "charging"
                        ? "ACTIVE SESSION"
                        : "YOUR NEXT RESERVATION"}
                    </small>
                    <h3>{current.charger_name}</h3>
                    <p>{date(current.start_at)} IST</p>
                  </div>
                  <span className="pill meta-chip">{current.status}</span>
                </div>
              )}
              {!user ? (
                <SignIn onClick={() => openModal("login")} />
              ) : bookings.length === 0 ? (
                <Empty
                  icon={CalendarDays}
                  title="Your next charge starts here"
                  text="Find a neighborhood charger and request a reservation."
                  action={() => go("discover")}
                  actionText="Discover chargers"
                />
              ) : (
                <div className="booking-list group-head">
                  {bookings.map((b) => (
                    <article className="booking-card card-section" key={b.id}>
                      <div className="booking-top agenda-item__content">
                        <div>
                          <span className={"status " + b.status}>
                            {b.status.replace(/_/g, " ")}
                          </span>
                          <h3>{b.charger_name}</h3>
                          <p>
                            {b.vehicle_name}
                            {b.registration_number
                              ? ` (${b.registration_number})`
                              : ""}{" "}
                            · {b.area}
                          </p>
                        </div>
                        <span className="booking-reference">
                          #{b.id.slice(0, 8).toUpperCase()}
                        </span>
                      </div>

                      <div className="booking-details agenda-item">
                        <div>
                          <small>ARRIVAL · IST</small>
                          <strong>{date(b.start_at)}</strong>
                        </div>
                        <div>
                          <small>DEPARTURE · IST</small>
                          <strong>{date(b.end_at)}</strong>
                        </div>
                        <div>
                          <small>LOCKED RATE</small>
                          <strong>{money(b.rate)}/kWh</strong>
                        </div>
                      </div>

                      {b.status === "pending_approval" && (
                        <div className="sec-banner sec-banner--amber">
                          <Clock size={16} />
                          <div>
                            <strong>Awaiting homeowner approval</strong>
                            <p>
                              This slot is temporarily held until{" "}
                              {b.expires_at ? date(b.expires_at) : "expiry"}{" "}
                              IST. Exact address and arrival code stay private
                              until accepted.
                            </p>
                          </div>
                        </div>
                      )}

                      {b.status === "confirmed" &&
                        b.address_privacy_state === "hidden_until_window" && (
                          <div className="sec-banner sec-banner--blue">
                            <Lock size={16} />
                            <div>
                              <strong>
                                Exact residential address & arrival code locked
                              </strong>
                              <p>
                                For homeowner privacy, exact address, bay
                                photos, and your 6-digit arrival code unlock at{" "}
                                {b.address_unlock_at
                                  ? date(b.address_unlock_at)
                                  : "the arrival window"}{" "}
                                IST.
                              </p>
                            </div>
                          </div>
                        )}

                      {b.address && (
                        <div className="sec-unlocked-box">
                          <p className="address">
                            <MapPin size={16} />
                            <strong>Exact Address:</strong> {b.address}
                          </p>
                          {b.instructions && (
                            <p className="muted">
                              <strong>Entry instructions:</strong>{" "}
                              {b.instructions}
                            </p>
                          )}
                          {b.photos && b.photos.length > 0 && (
                            <div className="sec-photo-strip">
                              {b.photos.map((src, idx) => (
                                <img
                                  key={idx}
                                  src={src}
                                  alt={`Designated charging area ${idx + 1}`}
                                />
                              ))}
                            </div>
                          )}
                          <small className="sec-recall-note">
                            Privacy notice: Exact address details already viewed
                            cannot be remotely recalled once unlocked.
                          </small>
                        </div>
                      )}

                      {b.decision_reason &&
                        ["rejected", "expired", "cancelled"].includes(
                          b.status,
                        ) && (
                          <p className="muted">Note: {b.decision_reason}</p>
                        )}

                      {b.source && (
                        <div className="session-data">
                          <span>
                            <Activity size={17} />
                            {(b.energy_kwh || 0).toFixed(3)} kWh
                          </span>
                          <span>
                            Calculated charge {money(b.cost_paise || 0)}
                          </span>
                          <span className="pill meta-chip">
                            {b.source} · unpaid
                          </span>
                        </div>
                      )}

                      <div className="booking-actions">
                        {b.status === "confirmed" && b.access_code && (
                          <>
                            <span className="access-code tile tile--ink">
                              Arrival code <strong>{b.access_code}</strong>
                            </span>
                            <button
                              className="button small secondary"
                              disabled={busy}
                              onClick={() =>
                                setConfirmCfg({
                                  open: true,
                                  title: "Regenerate arrival code?",
                                  message:
                                    "Your current 6-digit arrival code will stop working immediately and a new code will be issued.",
                                  confirmLabel: "Regenerate code",
                                  onConfirm: async () => {
                                    await act(async () => {
                                      await api(
                                        `/bookings/${b.id}/regenerate-code`,
                                        "POST",
                                      );
                                      await refresh();
                                      setConfirmCfg(null);
                                      setToast("New 6-digit arrival code issued.");
                                    });
                                  },
                                })
                              }
                            >
                              <RefreshCw size={14} /> Regenerate code
                            </button>
                          </>
                        )}

                        {b.status === "confirmed" && Boolean(b.code_locked) && (
                          <div className="sec-banner sec-banner--amber">
                            <Lock size={15} />
                            <span>
                              Arrival code locked after failed verification
                              attempts. Regenerate a new code to check in.
                            </span>
                            <button
                              className="button small"
                              disabled={busy}
                              onClick={() =>
                                act(async () => {
                                  await api(
                                    `/bookings/${b.id}/regenerate-code`,
                                    "POST",
                                  );
                                  await refresh();
                                  setToast("Arrival code unlocked & regenerated.");
                                })
                              }
                            >
                              Regenerate code
                            </button>
                          </div>
                        )}

                        {["pending_approval", "confirmed"].includes(
                          b.status,
                        ) && (
                          <button
                            className="button secondary"
                            disabled={busy}
                            onClick={() =>
                              setConfirmCfg({
                                open: true,
                                title: "Cancel booking?",
                                message:
                                  "Cancelling will release the time slot and immediately invalidate any arrival code.",
                                confirmLabel: "Cancel booking",
                                danger: true,
                                onConfirm: async () => {
                                  await act(async () => {
                                    await api(
                                      `/bookings/${b.id}/cancel`,
                                      "POST",
                                    );
                                    await refresh();
                                    setConfirmCfg(null);
                                    setToast("Reservation cancelled.");
                                  });
                                },
                              })
                            }
                          >
                            Cancel booking
                          </button>
                        )}

                        {["confirmed", "charging", "completed"].includes(
                          b.status,
                        ) && (
                          <button
                            className="button small secondary"
                            onClick={() => setCheckoutBookingId(b.id)}
                          >
                            <CreditCard size={14} /> Pay / Receipt
                          </button>
                        )}

                        {b.status === "completed" && (
                          <button
                            className="button small secondary"
                            onClick={() =>
                              setReviewTarget({
                                bookingId: b.id,
                                role: "driver",
                                label: `${b.charger_name} (${b.area})`,
                              })
                            }
                          >
                            <Star size={14} /> Rate station
                          </button>
                        )}

                        {["confirmed", "charging", "completed"].includes(
                          b.status,
                        ) && (
                          <button
                            className="button small"
                            onClick={() => setProtectionBookingId(b.id)}
                          >
                            <ShieldCheck size={14} /> Inspections & Monitor
                          </button>
                        )}

                        {["confirmed", "charging", "completed"].includes(
                          b.status,
                        ) && (
                          <button
                            className="button small secondary"
                            onClick={() =>
                              setDisputeWizard({
                                open: true,
                                bookingId: b.id,
                                chargerLabel: `${b.charger_name} (${b.area})`,
                              })
                            }
                          >
                            <Scale size={14} /> Raise Dispute
                          </button>
                        )}

                        <button
                          className="button small secondary"
                          onClick={() => {
                            setReportDefaults({
                              booking_id: b.id,
                              reported_user_id: b.host_id,
                            });
                            setReportOpen(true);
                          }}
                        >
                          <Flag size={14} /> Report concern
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}

          {page === "disputes" && (
            <>
              <PageHeading
                eyebrow="NXTCHARGE DAMAGE PROTECTION"
                title="My Disputes & Claims."
                text="Track submitted disputes, respond to evidence requests, and review resolution timelines."
              />
              {!user ? (
                <SignIn onClick={() => openModal("login")} />
              ) : (
                <MyDisputesView
                  disputes={disputes}
                  api={api}
                  onRefresh={() => refresh()}
                  onNotify={(m) => setToast(m)}
                />
              )}
            </>
          )}

          {page === "garage" && (
            <>
              <PageHeading
                eyebrow="READY FOR THE ROAD"
                title="Your electric garage."
                text="Register your EV with Indian number-plate format verification."
                action={() =>
                  user ? openModal("vehicle") : openModal("login")
                }
                actionText="Add vehicle"
              />
              {!user ? (
                <SignIn onClick={() => openModal("login")} />
              ) : vehicles.length ? (
                <div className="charger-grid">
                  {vehicles.map((v) => (
                    <div className="vehicle-card" key={v.id}>
                      <div className="card-title-row">
                        <Car size={44} strokeWidth={1.3} />
                        <VerificationBadge
                          status={v.verification_status}
                          labelOverride={
                            v.verification_status === "verified"
                              ? "Format Verified (Not Gov/Vahan)"
                              : undefined
                          }
                        />
                      </div>
                      <h2>{v.name}</h2>
                      {v.registration_number && (
                        <p className="mono">{v.registration_number}</p>
                      )}
                      <p>
                        {v.vehicle_type || "EV"} · {v.connector} · {v.max_kw} kW
                        AC
                      </p>
                      {v.verification_note && (
                        <small className="muted">{v.verification_note}</small>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <Empty
                  icon={Car}
                  title="Make room for your EV"
                  text="Add a verified vehicle before requesting a residential charger booking."
                  action={() => openModal("vehicle")}
                  actionText="Add vehicle"
                />
              )}
            </>
          )}

          {page === "impact" && (
            <>
              <PageHeading
                eyebrow="UNDERSTAND EVERY KILOWATT-HOUR"
                title="Good energy. Clear evidence."
                text="Your charging data, from meter readings recorded by your hosts."
              />
              {!user ? (
                <SignIn onClick={() => openModal("login")} />
              ) : (
                <>
                  <div className="stats-grid">
                    <Stat
                      icon={Zap}
                      label="Metered energy"
                      value={`${(impact?.metered_kwh || 0).toFixed(2)} kWh`}
                      detail="From host-entered meter readings"
                    />
                    <Stat
                      icon={CalendarDays}
                      label="Charging sessions"
                      value={impact?.sessions || 0}
                      detail="All recorded sessions"
                    />
                  </div>
                  <div className="insight-panel tile">
                    <div className="insight-symbol">
                      <Sun size={52} />
                    </div>
                    <div>
                      <span className="eyebrow">
                        SOLAR AWARE, EVIDENCE FIRST
                      </span>
                      <h2>A greener charge starts with better data.</h2>
                      <p>
                        Rooftop solar is currently reported by hosts. Verified
                        solar contribution and avoided emissions will appear
                        once inverter, meter and emissions-factor data are
                        connected.
                      </p>
                      <div className="insight-values">
                        <div>
                          <strong>—</strong>
                          <span>Verified solar kWh</span>
                        </div>
                        <div>
                          <strong>—</strong>
                          <span>Estimated avoided CO₂</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="info-panel">
                    <h3>How your session energy is calculated</h3>
                    <p>
                      Your host verifies your arrival code and records the
                      charger meter at arrival and departure.
                    </p>
                  </div>
                </>
              )}
            </>
          )}

          {page === "host" && (
            <>
              <PageHeading
                eyebrow="HOMEOWNER CONTROL & SECURITY"
                title="Welcome to your host workspace."
                text="Control who visits, approve verified requests, and protect your residential privacy."
                action={() => openModal("charger")}
                actionText="Add charging point"
              />
              {user && ["host", "admin"].includes(user.role) ? (
                <>
                  {!isDriverFullyVerified && (
                    <div className="sec-banner sec-banner--amber">
                      <AlertTriangle size={18} />
                      <div>
                        <strong>
                          Identity verification required for listing approval
                        </strong>
                        <p>
                          Complete your mobile & demo identity verification in
                          Secure Access before administrators can approve your
                          charging listings.
                        </p>
                      </div>
                      <button
                        className="button small"
                        onClick={() => go("security")}
                      >
                        Verify now
                      </button>
                    </div>
                  )}

                  <div className="stats-grid">
                    <Stat
                      icon={Plug}
                      label="Your charging points"
                      value={hostChargers.length}
                      detail={`${hostChargers.filter((c) => c.status === "approved").length} approved listings`}
                    />
                    <Stat
                      icon={Clock}
                      label="Pending approvals"
                      value={pendingHostCount}
                      detail="Review verified driver & EV details"
                    />
                    <Stat
                      icon={Wallet}
                      label="Calculated session value"
                      value={money(
                        hostBookings.reduce(
                          (a, b) => a + (b.cost_paise || 0),
                          0,
                        ),
                      )}
                      detail="Calculated from completed meter records"
                    />
                  </div>

                  <div className="section-heading">
                    <h2>Your charging points</h2>
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          await api("/demo/quickstart", "POST", {});
                          await refresh();
                          setToast(
                            "Demo host bookings & active session ready for inspection & disputes!",
                          );
                        })
                      }
                    >
                      <Plus size={14} /> Load demo bookings
                    </button>
                  </div>
                  {hostChargers.length ? (
                    <div className="table-wrap card-section">
                      <table>
                        <thead>
                          <tr>
                            <th>Charging point</th>
                            <th>Access type</th>
                            <th>Power / rate</th>
                            <th>Hours · IST</th>
                            <th>Review</th>
                            <th>Availability</th>
                          </tr>
                        </thead>
                        <tbody>
                          {hostChargers.map((c) => (
                            <tr key={c.id}>
                              <td>
                                <strong>{c.name}</strong>
                                <small>{c.area}</small>
                              </td>
                              <td>
                                {LOCATION_LABELS[c.location_type || ""] ||
                                  "Dedicated parking"}
                              </td>
                              <td>
                                {c.kw} kW · {money(c.price)}/kWh
                              </td>
                              <td>
                                {c.open_hour}:00–{c.close_hour}:00
                              </td>
                              <td>
                                <span className={"status " + c.status}>
                                  {c.status}
                                </span>
                                {Boolean(c.suspended) && (
                                  <span className="sec-badge sec-badge--red">
                                    SUSPENDED
                                  </span>
                                )}
                              </td>
                              <td>
                                <div className="inline-actions">
                                  <button
                                    className="button small secondary"
                                    onClick={() => setScheduleCharger(c)}
                                  >
                                    <Calendar size={13} /> Availability & Solar
                                  </button>
                                  <button
                                    className="button small secondary"
                                    onClick={() => setSafetyCharger(c)}
                                  >
                                    <ShieldCheck size={13} /> Safety & Deposit
                                  </button>
                                  <button
                                    className={
                                      "button small " +
                                      (!c.enabled
                                        ? "secondary tag--paused"
                                        : "tag--available")
                                    }
                                    disabled={busy || Boolean(c.suspended)}
                                    onClick={() =>
                                      act(async () => {
                                        await api(
                                          "/host/chargers/" + c.id,
                                          "PATCH",
                                          { enabled: !c.enabled },
                                        );
                                        await refresh();
                                        setToast(
                                          "Availability updated. Existing bookings are retained.",
                                        );
                                      })
                                    }
                                  >
                                    {c.suspended
                                      ? "Suspended"
                                      : c.enabled
                                        ? "Accepting bookings"
                                        : "Paused"}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty
                      icon={Plug}
                      title="Your first charging point"
                      text="Add a charging bay with our safety checklist and submit for administrator review."
                    />
                  )}

                  <div className="section-heading">
                    <h2>Incoming requests & reservations</h2>
                  </div>
                  <HostBookings
                    bookings={hostBookings}
                    busy={busy}
                    onApprove={(b) =>
                      setConfirmCfg({
                        open: true,
                        title: `Approve ${b.driver_name}'s request?`,
                        message: `Accepting confirms the ${date(b.start_at)} slot, generates a 6-digit arrival code, and schedules exact address reveal 60 minutes prior to arrival.`,
                        confirmLabel: "Approve booking",
                        onConfirm: async () => {
                          await act(async () => {
                            await api(`/host/bookings/${b.id}/decision`, "POST", {
                              decision: "approve",
                            });
                            await refresh();
                            setConfirmCfg(null);
                            setToast(
                              "Booking approved. Arrival code generated for driver.",
                            );
                          });
                        },
                      })
                    }
                    onReject={(b) =>
                      setConfirmCfg({
                        open: true,
                        title: `Decline ${b.driver_name}'s request?`,
                        message:
                          "Declining frees this time slot immediately and keeps your exact residential address hidden.",
                        confirmLabel: "Reject request",
                        danger: true,
                        withReason: true,
                        reasonPlaceholder:
                          "Optional note to driver (e.g. driveway unavailable)",
                        onConfirm: async (reason) => {
                          await act(async () => {
                            await api(`/host/bookings/${b.id}/decision`, "POST", {
                              decision: "reject",
                              reason,
                            });
                            await refresh();
                            setConfirmCfg(null);
                            setToast("Booking request declined.");
                          });
                        },
                      })
                    }
                    onCheckIn={(b) => {
                      setError("");
                      setCheckInBooking(b);
                    }}
                    onInspect={(b) => setProtectionBookingId(b.id)}
                    onDispute={(b) =>
                      setDisputeWizard({
                        open: true,
                        bookingId: b.id,
                        chargerLabel: b.charger_name,
                        presetCategory: "charger_damage",
                      })
                    }
                    onCancel={(b) =>
                      setConfirmCfg({
                        open: true,
                        title: "Cancel confirmed booking?",
                        message:
                          "Cancelling revokes the driver's arrival code and future access. Remember that address details already viewed cannot be recalled.",
                        confirmLabel: "Cancel booking",
                        danger: true,
                        onConfirm: async () => {
                          await act(async () => {
                            await api(`/bookings/${b.id}/cancel`, "POST");
                            await refresh();
                            setConfirmCfg(null);
                            setToast("Reservation cancelled.");
                          });
                        },
                      })
                    }
                    onReport={(b) => {
                      setReportDefaults({
                        booking_id: b.id,
                        reported_user_id: b.driver_id,
                      });
                      setReportOpen(true);
                    }}
                    onBlock={(b) =>
                      setConfirmCfg({
                        open: true,
                        title: `Block ${b.driver_name}?`,
                        message:
                          "Blocking prevents this driver from requesting any future bookings with you and cancels upcoming pending/confirmed bookings between you.",
                        confirmLabel: "Block driver",
                        danger: true,
                        withReason: true,
                        reasonPlaceholder: "Reason for blocking",
                        onConfirm: async (reason) => {
                          await act(async () => {
                            await api("/security/blocks", "POST", {
                              blocked_user_id: b.driver_id,
                              reason,
                            });
                            await refresh();
                            setConfirmCfg(null);
                            setToast(`${b.driver_name} blocked.`);
                          });
                        },
                      })
                    }
                  />
                </>
              ) : (
                <SignIn onClick={() => openModal("login")} />
              )}
            </>
          )}

          {page === "admin" && user?.role === "admin" && (
            <>
              <PageHeading
                eyebrow="TRUST, COMPLIANCE & NETWORK OPERATIONS"
                title="Network operations."
                text="Review host identity status, restricted access checklists, verification queues, and safety reports."
              />
              <div className="stats-grid">
                <Stat
                  icon={Plug}
                  label="Total listings"
                  value={adminChargers.length}
                  detail={`${adminChargers.filter((c) => c.status === "pending").length} awaiting review`}
                />
                <Stat
                  icon={ShieldCheck}
                  label="Identity submissions"
                  value={adminVerifications.identities.length}
                  detail={`${adminVerifications.identities.filter((i) => i.status === "pending_verification").length} pending review`}
                />
                <Stat
                  icon={Flag}
                  label="Safety reports"
                  value={adminReports.length}
                  detail={`${adminReports.filter((r) => r.status === "open").length} open incidents`}
                />
              </div>

              <div className="section-heading">
                <h2>Charger review queue</h2>
              </div>
              <div className="table-wrap card-section">
                <table>
                  <thead>
                    <tr>
                      <th>Charging point & safety</th>
                      <th>Host & KYC</th>
                      <th>Status</th>
                      <th>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminChargers.map((c) => {
                      const hostVerified =
                        c.host_identity_status === "verified" &&
                        c.host_mobile_verified === 1;
                      return (
                        <tr key={c.id}>
                          <td>
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "4px",
                              }}
                            >
                              <strong>{c.name}</strong>
                              <small>
                                {c.area} · {c.address}
                              </small>
                              <small>
                                Access:{" "}
                                {LOCATION_LABELS[c.location_type || ""] ||
                                  "Dedicated parking"}{" "}
                                · Inspection:{" "}
                                {(c.professional_inspection_status || "self_reported").replace(/_/g, " ")}{" "}
                                · Earthing: {c.earthing_status || "self_reported"}
                              </small>
                              {Boolean(c.suspended) && (
                                <span className="sec-badge sec-badge--red">
                                  SUSPENDED: {c.suspension_reason}
                                </span>
                              )}
                              {c.photos && c.photos.length > 0 && (
                                <div className="sec-photo-strip compact">
                                  {c.photos.map((src, idx) => (
                                    <img
                                      key={idx}
                                      src={src}
                                      alt={`Bay ${idx + 1}`}
                                    />
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                          <td>
                            <strong>{c.host_name}</strong>
                            <div>
                              <VerificationBadge
                                status={c.host_identity_status}
                              />
                            </div>
                          </td>
                          <td>
                            <span className={"status " + c.status}>
                              {c.status}
                            </span>
                          </td>
                          <td>
                            <div className="inline-actions">
                              {c.status !== "approved" && (
                                <button
                                  className="button small"
                                  disabled={busy || !hostVerified}
                                  title={
                                    hostVerified
                                      ? "Approve listing"
                                      : "Host must complete identity & mobile verification first"
                                  }
                                  onClick={() =>
                                    act(async () => {
                                      await api(
                                        `/admin/chargers/${c.id}/review`,
                                        "POST",
                                        { status: "approved" },
                                      );
                                      await refresh();
                                      setToast(
                                        `${c.name} approved! Now live on discovery.`,
                                      );
                                    })
                                  }
                                >
                                  Approve
                                </button>
                              )}
                              {c.status !== "rejected" && (
                                <button
                                  className="button small secondary"
                                  disabled={busy}
                                  onClick={() =>
                                    act(async () => {
                                      await api(
                                        `/admin/chargers/${c.id}/review`,
                                        "POST",
                                        { status: "rejected" },
                                      );
                                      await refresh();
                                      setToast(`${c.name} rejected.`);
                                    })
                                  }
                                >
                                  Reject
                                </button>
                              )}
                              <button
                                className={`button small ${c.suspended ? "" : "sec-btn-danger"}`}
                                disabled={busy}
                                onClick={() =>
                                  act(async () => {
                                    await api(
                                      `/admin/chargers/${c.id}/safety-review`,
                                      "POST",
                                      {
                                        action: c.suspended
                                          ? "unsuspend"
                                          : "suspend",
                                        note: c.suspended
                                          ? "Reinstated after administrator safety verification"
                                          : "Temporarily suspended by Trust & Safety pending electrical inspection",
                                      },
                                    );
                                    await refresh();
                                    setToast(
                                      c.suspended
                                        ? `${c.name} unsuspended.`
                                        : `${c.name} suspended from bookings.`,
                                    );
                                  })
                                }
                              >
                                {c.suspended ? "Unsuspend" : "Suspend"}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="section-heading">
                <h2>Identity & vehicle verification reviews</h2>
              </div>
              <div className="table-wrap card-section">
                <table>
                  <thead>
                    <tr>
                      <th>Account / Vehicle</th>
                      <th>Details</th>
                      <th>Status</th>
                      <th>Review</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminVerifications.identities.map((iv) => (
                      <tr key={iv.id}>
                        <td>
                          <strong>{iv.full_name}</strong>
                          <small>
                            {iv.email} · {iv.role}
                          </small>
                        </td>
                        <td>
                          <small>
                            {iv.gov_id_masked || "No ID"} ·{" "}
                            {iv.mobile_masked || "No phone"}
                          </small>
                        </td>
                        <td>
                          <VerificationBadge status={iv.status} />
                        </td>
                        <td>
                          <div className="inline-actions">
                            {iv.status !== "verified" && (
                              <button
                                className="button small"
                                disabled={busy}
                                onClick={() =>
                                  act(async () => {
                                    await api(
                                      `/admin/verifications/${iv.user_id}/review`,
                                      "POST",
                                      {
                                        status: "verified",
                                        reason:
                                          "Approved by administrator (Demo KYC)",
                                      },
                                    );
                                    await refresh();
                                    setToast("Identity marked verified.");
                                  })
                                }
                              >
                                Verify
                              </button>
                            )}
                            {iv.status !== "rejected" && (
                              <button
                                className="button small secondary"
                                disabled={busy}
                                onClick={() =>
                                  act(async () => {
                                    await api(
                                      `/admin/verifications/${iv.user_id}/review`,
                                      "POST",
                                      {
                                        status: "rejected",
                                        reason: "Declined by administrator",
                                      },
                                    );
                                    await refresh();
                                  })
                                }
                              >
                                Reject
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {adminVerifications.vehicles
                      .filter((v) => v.verification_method === "manual_review")
                      .map((v) => (
                        <tr key={v.id}>
                          <td>
                            <strong>
                              Vehicle: {v.manufacturer} {v.model}
                            </strong>
                            <small>{v.owner_name}</small>
                          </td>
                          <td>
                            <small className="mono">
                              {v.registration_number} · {v.verification_note}
                            </small>
                          </td>
                          <td>
                            <VerificationBadge status={v.verification_status} />
                          </td>
                          <td>
                            <div className="inline-actions">
                              {v.verification_status !== "verified" && (
                                <button
                                  className="button small"
                                  disabled={busy}
                                  onClick={() =>
                                    act(async () => {
                                      await api(
                                        `/admin/vehicles/${v.id}/review`,
                                        "POST",
                                        {
                                          status: "verified",
                                          note: "Manual registration exception approved (Demo)",
                                        },
                                      );
                                      await refresh();
                                      setToast("Vehicle exception approved.");
                                    })
                                  }
                                >
                                  Verify EV
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    {adminVerifications.identities.length === 0 && (
                      <tr>
                        <td colSpan={4} className="muted">
                          No identity submissions yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="section-heading">
                <h2>Safety incident reports</h2>
              </div>
              <div className="table-wrap card-section">
                <table>
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Reporter / Target</th>
                      <th>Description</th>
                      <th>Status</th>
                      <th>Resolve</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminReports.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.category.replace(/_/g, " ")}</strong>
                        </td>
                        <td>
                          <small>
                            By {r.reporter_name}
                            {r.reported_user_name
                              ? ` → ${r.reported_user_name}`
                              : ""}
                          </small>
                        </td>
                        <td>
                          <small>{r.description}</small>
                        </td>
                        <td>
                          <span className={`status ${r.status}`}>
                            {r.status.replace(/_/g, " ")}
                          </span>
                        </td>
                        <td>
                          {r.status !== "resolved" && (
                            <button
                              className="button small"
                              disabled={busy}
                              onClick={() =>
                                act(async () => {
                                  await api(
                                    `/admin/reports/${r.id}/resolve`,
                                    "POST",
                                    {
                                      status: "resolved",
                                      resolution_note:
                                        "Reviewed and handled by Trust & Safety.",
                                    },
                                  );
                                  await refresh();
                                  setToast("Safety report resolved.");
                                })
                              }
                            >
                              Resolve
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {adminReports.length === 0 && (
                      <tr>
                        <td colSpan={5} className="muted">
                          No safety reports filed.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <AdminDisputesWorkspace
                user={user}
                api={api}
                onNotify={(m) => setToast(m)}
                onGlobalRefresh={() => refresh()}
              />

              <AdminOpsOverviewSection
                api={api}
                onNotify={(m) => setToast(m)}
                onGlobalRefresh={() => refresh()}
              />

              <div className="section-heading">
                <h2>Security audit trail</h2>
                <input
                  aria-label="Filter audit events"
                  placeholder="Search audit logs…"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  style={{ maxWidth: 260 }}
                />
              </div>
              <div className="activity-list card-section group-head">
                {audit.length ? (
                  audit
                    .filter((a) =>
                      !auditSearch.trim()
                        ? true
                        : (
                            (a.summary || "") +
                            " " +
                            a.action +
                            " " +
                            (a.actor_name || "")
                          )
                            .toLowerCase()
                            .includes(auditSearch.toLowerCase()),
                    )
                    .map((a) => (
                    <div key={a.id}>
                      <ShieldCheck size={18} />
                      <div>
                        <strong>{a.summary || a.action}</strong>
                        <p>
                          {a.actor_name} · {a.action} ·{" "}
                          {String(a.target_id || "").slice(0, 8)}
                        </p>
                      </div>
                      <small>{a.created_at} UTC</small>
                    </div>
                  ))
                ) : (
                  <p className="muted">Platform actions will appear here.</p>
                )}
              </div>
            </>
          )}

          {page === "notifications" && (
            <>
              <PageHeading
                eyebrow="IN THE LOOP"
                title="Notification Center."
                text="Real-time alerts scoped strictly to your account across bookings, payments, disputes, and charger safety."
              />
              {user ? (
                <div className="card-section" style={{ padding: 18 }}>
                  <div className="sec-card-head" style={{ marginBottom: 14 }}>
                    <div className="inline-actions">
                      {["all", "booking", "charging", "payment", "dispute", "safety", "maintenance"].map(
                        (cat) => (
                          <button
                            key={cat}
                            type="button"
                            className={`button small ${notifCategory === cat ? "" : "secondary"}`}
                            onClick={() => setNotifCategory(cat)}
                          >
                            {cat === "all" ? `All (${notifications.length})` : cat}
                          </button>
                        ),
                      )}
                    </div>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        className="button small secondary"
                        onClick={() =>
                          act(async () => {
                            await api("/notifications/read-all", "PATCH");
                            await refresh();
                            setToast("All notifications marked read.");
                          })
                        }
                      >
                        <Check size={14} /> Mark all read ({unreadCount})
                      </button>
                    )}
                  </div>
                  <div className="activity-list">
                    {notifications.filter((n) =>
                      notifCategory === "all"
                        ? true
                        : (n.category || "booking") === notifCategory,
                    ).length ? (
                      notifications
                        .filter((n) =>
                          notifCategory === "all"
                            ? true
                            : (n.category || "booking") === notifCategory,
                        )
                        .map((n) => (
                          <div
                            key={n.id}
                            className={!n.read_at ? "notif-unread" : ""}
                          >
                            <Bell size={18} />
                            <div style={{ flex: 1 }}>
                              <strong>{n.message}</strong>
                              <p>
                                <span className="pill">{n.category || "booking"}</span>{" "}
                                · {n.created_at} UTC
                              </p>
                            </div>
                            <div className="inline-actions">
                              {n.related_booking_id && (
                                <button
                                  type="button"
                                  className="button small secondary"
                                  onClick={() => {
                                    setProtectionBookingId(n.related_booking_id);
                                  }}
                                >
                                  View booking
                                </button>
                              )}
                              {!n.read_at && (
                                <button
                                  type="button"
                                  className="button small secondary"
                                  onClick={() =>
                                    act(async () => {
                                      await api(`/notifications/${n.id}/read`, "PATCH");
                                      await refresh();
                                    })
                                  }
                                >
                                  Mark read
                                </button>
                              )}
                            </div>
                          </div>
                        ))
                    ) : (
                      <p className="muted">No notifications in this category.</p>
                    )}
                  </div>
                </div>
              ) : (
                <SignIn onClick={() => openModal("login")} />
              )}
            </>
          )}

          <footer>
            <span className="footer-brand">
              <Zap size={17} /> NXTCharge Secure Access
            </span>
            <span>
              Controlled residential charging · Verified access · Privacy-first
            </span>
          </footer>
        </main>
      </div>

      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}

      {(modal || selected) && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) {
              setModal(null);
              setSelected(null);
              setError("");
            }
          }}
        >
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={selected ? "Reserve charger" : modal || "Form"}
          >
            <button
              className="modal-close icon-button"
              aria-label="Close dialog"
              onClick={() => {
                setModal(null);
                setSelected(null);
                setError("");
              }}
            >
              <X size={22} />
            </button>

            {(modal === "login" || modal === "register") && (
              <>
                <div className="auth-role-tabs">
                  <button
                    type="button"
                    className={
                      "auth-role-tab " + (authRole === "user" ? "active" : "")
                    }
                    onClick={() => {
                      setAuthRole("user");
                      setLoginEmail("");
                      setLoginPassword("");
                      setError("");
                    }}
                  >
                    <UserIcon size={15} /> Driver & Host
                  </button>
                  <button
                    type="button"
                    className={
                      "auth-role-tab " + (authRole === "admin" ? "active" : "")
                    }
                    onClick={() => {
                      setAuthRole("admin");
                      if (modal === "register") setModal("login");
                      setLoginEmail("admin@nxtcharge.com");
                      setLoginPassword("AdminPassword123!");
                      setError("");
                    }}
                  >
                    <ShieldCheck size={15} /> Network Admin
                  </button>
                </div>

                <span className="modal-icon">
                  {authRole === "admin" ? (
                    <ShieldCheck size={25} />
                  ) : (
                    <Zap size={25} />
                  )}
                </span>
                <div className="eyebrow">
                  {authRole === "admin"
                    ? "NETWORK OPERATIONS & APPROVALS"
                    : "WELCOME TO THE NEIGHBORHOOD"}
                </div>
                <h2>
                  {authRole === "admin"
                    ? "Administrator Portal."
                    : modal === "login"
                      ? "Good to have you back."
                      : "Your next chapter starts here."}
                </h2>
                <p>
                  {authRole === "admin"
                    ? "Sign in to review host verifications, listings, and safety reports."
                    : modal === "login"
                      ? "Sign in to manage your charging journey."
                      : "Create your NXTCharge account."}
                </p>

                {authRole === "admin" && (
                  <div className="admin-notice-pill">
                    <ShieldCheck size={16} />
                    <span>
                      Operator credentials prefilled for one-click access.
                    </span>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    const d = formData(e);
                    act(async () => {
                      const { user: u } = await api(
                        "/auth/" + (modal === "login" ? "login" : "register"),
                        "POST",
                        d,
                      );
                      setUser(u);
                      await refresh(u);
                      if (u.role === "admin") setPage("admin");
                      else if (u.role === "host") setPage("host");
                      setModal(null);
                      setToast(
                        u.role === "admin"
                          ? "Welcome, Administrator. Review queue ready."
                          : `Welcome, ${u.name.split(" ")[0]}.`,
                      );
                    });
                  }}
                >
                  {modal === "register" && authRole === "user" && (
                    <>
                      <label>
                        Full name
                        <input
                          name="name"
                          minLength={2}
                          required
                          autoComplete="name"
                        />
                      </label>
                      <label>
                        I’m here to
                        <select
                          name="role"
                          value={authMode}
                          onChange={(e) => setAuthMode(e.target.value)}
                        >
                          <option value="driver">
                            Find and book charging
                          </option>
                          <option value="host">Host a charging point</option>
                        </select>
                      </label>
                    </>
                  )}
                  <label>
                    Email address
                    <input
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder={
                        authRole === "admin"
                          ? "admin@nxtcharge.com"
                          : "you@example.com"
                      }
                    />
                  </label>
                  <label>
                    Password
                    <input
                      name="password"
                      type="password"
                      minLength={10}
                      maxLength={128}
                      autoComplete={
                        modal === "login" ? "current-password" : "new-password"
                      }
                      required
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="At least 10 characters"
                    />
                  </label>
                  {error && (
                    <p className="error" role="alert">
                      {error}
                    </p>
                  )}
                  <button className="button full" disabled={busy}>
                    {busy
                      ? "Please wait…"
                      : authRole === "admin"
                        ? "Sign in as Administrator"
                        : modal === "login"
                          ? "Sign in"
                          : "Create account"}
                    <ArrowRight size={17} />
                  </button>

                  {authRole === "user" && modal === "login" && (
                    <>
                      <div className="auth-or-divider">
                        <span>IDEATHON DEMO QUICK-LOGIN</span>
                      </div>
                      <div className="inline-actions" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                        <button
                          type="button"
                          className="button small secondary"
                          disabled={busy}
                          onClick={() =>
                            act(async () => {
                              const { user: u } = await api(
                                "/auth/demo-login",
                                "POST",
                                { role: "driver" },
                              );
                              setUser(u);
                              await refresh(u);
                              setPage("bookings");
                              setModal(null);
                              setToast(
                                "Signed in as Demo EV Driver with ready bookings, checkout & disputes!",
                              );
                            })
                          }
                        >
                          <Car size={15} /> Demo EV Driver
                        </button>
                        <button
                          type="button"
                          className="button small secondary"
                          disabled={busy}
                          onClick={() =>
                            act(async () => {
                              const { user: u } = await api(
                                "/auth/demo-login",
                                "POST",
                                { role: "host" },
                              );
                              setUser(u);
                              await refresh(u);
                              setPage("host");
                              setModal(null);
                              setToast(
                                "Signed in as Demo Homeowner with chargers & active reservations!",
                              );
                            })
                          }
                        >
                          <Home size={15} /> Demo Homeowner
                        </button>
                      </div>
                      <button
                        type="button"
                        className="button full secondary admin-quick-btn"
                        disabled={busy}
                        onClick={() => {
                          act(async () => {
                            const { user: u } = await api(
                              "/auth/login",
                              "POST",
                              {
                                email: "admin@nxtcharge.com",
                                password: "AdminPassword123!",
                              },
                            );
                            setUser(u);
                            await refresh(u);
                            setPage("admin");
                            setModal(null);
                            setToast(
                              "Signed in as Administrator. Review queue ready.",
                            );
                          });
                        }}
                      >
                        <ShieldCheck size={16} /> Sign in as Administrator
                      </button>
                    </>
                  )}
                </form>
                <p className="form-switch">
                  {modal === "login"
                    ? "New to NXTCharge?"
                    : "Already a member?"}{" "}
                  <button
                    onClick={() =>
                      openModal(
                        modal === "login" ? "register" : "login",
                        authRole,
                      )
                    }
                  >
                    {modal === "login" ? "Create an account" : "Sign in"}
                  </button>
                  {modal === "login" && (
                    <>
                      {" · "}
                      <button
                        type="button"
                        onClick={() => {
                          setModal(null);
                          setRecoveryOpen(true);
                        }}
                      >
                        Forgot password?
                      </button>
                    </>
                  )}
                </p>
              </>
            )}

            {modal === "vehicle" && (
              <>
                <span className="modal-icon">
                  <Car size={25} />
                </span>
                <h2>Register & verify your EV</h2>
                <p>
                  Enter your Indian EV registration plate and AC charging
                  limits.
                </p>
                <form
                  onSubmit={(e) => {
                    const d = formData(e);
                    act(async () => {
                      await api("/vehicles", "POST", {
                        registration_number: d.registration_number,
                        manufacturer: d.manufacturer,
                        model: d.model,
                        vehicle_type: d.vehicle_type,
                        connector: d.connector,
                        max_kw: Number(d.max_kw),
                        manual_review_exception: manualVehicleException,
                        exception_reason: d.exception_reason || "",
                      });
                      await refresh();
                      setModal(null);
                      setToast(
                        manualVehicleException
                          ? "Vehicle submitted for manual review."
                          : "Vehicle verified (Format check — Demo) and added to your garage.",
                      );
                    });
                  }}
                >
                  <label>
                    Indian vehicle registration number
                    <input
                      name="registration_number"
                      required
                      placeholder="e.g. MH 12 AB 1234 or 22 BH 1234 AA"
                    />
                  </label>
                  <div className="form-grid">
                    <label>
                      Manufacturer
                      <input
                        name="manufacturer"
                        required
                        minLength={2}
                        placeholder="e.g. Tata Motors"
                      />
                    </label>
                    <label>
                      Model
                      <input
                        name="model"
                        required
                        placeholder="e.g. Nexon EV"
                      />
                    </label>
                    <label>
                      Vehicle type
                      <select name="vehicle_type" defaultValue="4W EV">
                        <option value="2W EV">2W EV</option>
                        <option value="3W EV">3W EV</option>
                        <option value="4W EV">4W EV</option>
                        <option value="SUV EV">SUV EV</option>
                        <option value="Commercial EV">Commercial EV</option>
                      </select>
                    </label>
                    <label>
                      Connector
                      <select name="connector">
                        <option>Type 2</option>
                        <option>CCS2</option>
                        <option>Bharat AC</option>
                      </select>
                    </label>
                  </div>
                  <label>
                    Maximum supported charging power (kW)
                    <input
                      name="max_kw"
                      type="number"
                      min="0.1"
                      max="350"
                      step="0.1"
                      defaultValue="7.2"
                      required
                    />
                  </label>
                  <label className="sec-consent-check">
                    <input
                      type="checkbox"
                      checked={manualVehicleException}
                      onChange={(e) =>
                        setManualVehicleException(e.target.checked)
                      }
                    />
                    <span>
                      Request manual review exception (for temporary TR / new EV
                      / diplomatic plates)
                    </span>
                  </label>
                  {manualVehicleException && (
                    <label>
                      Exception explanation
                      <input
                        name="exception_reason"
                        required
                        minLength={5}
                        placeholder="e.g. New vehicle with temporary registration plate"
                      />
                    </label>
                  )}
                  {error && <p className="error">{error}</p>}
                  <button disabled={busy} className="button full">
                    Save & check vehicle
                  </button>
                </form>
              </>
            )}

            {modal === "charger" && (
              <>
                <span className="modal-icon">
                  <Plug size={25} />
                </span>
                <h2>List a restricted residential charger</h2>
                <p>
                  Complete location details, safety checklist, and optional bay
                  photos for admin review.
                </p>
                <form
                  onSubmit={(e) => {
                    const d = formData(e);
                    act(async () => {
                      await api("/host/chargers", "POST", {
                        ...d,
                        lat: Number(d.lat),
                        lng: Number(d.lng),
                        kw: Number(d.kw),
                        price: Math.round(Number(d.price) * 100),
                        open_hour: Number(d.open_hour),
                        close_hour: Number(d.close_hour),
                        solar: d.solar === "on",
                        checklist_no_living_access:
                          d.checklist_no_living_access === "on",
                        checklist_visitor_suitable:
                          d.checklist_visitor_suitable === "on",
                        checklist_permission_confirmed:
                          d.checklist_permission_confirmed === "on",
                        checklist_instructions_accurate:
                          d.checklist_instructions_accurate === "on",
                        photos: chargerPhotos,
                      });
                      await refresh();
                      setModal(null);
                      setToast("Charging point submitted for admin review.");
                    });
                  }}
                >
                  <label>
                    Charging point name
                    <input
                      name="name"
                      minLength={3}
                      required
                      placeholder="e.g. The Garden Garage"
                    />
                  </label>
                  <label>
                    Charging location type
                    <select
                      name="location_type"
                      defaultValue="dedicated_parking"
                    >
                      <option value="outdoor_driveway">Outdoor driveway</option>
                      <option value="dedicated_parking">
                        Dedicated parking space
                      </option>
                      <option value="separate_garage">
                        Separate-access garage
                      </option>
                      <option value="housing_society">
                        Housing society parking
                      </option>
                      <option value="commercial_parking">
                        Commercial parking area
                      </option>
                    </select>
                  </label>
                  <label>
                    Neighborhood (shown publicly)
                    <input
                      name="area"
                      minLength={3}
                      required
                      placeholder="Indiranagar, Bengaluru"
                    />
                  </label>
                  <label>
                    Private street address
                    <input name="address" minLength={8} required />
                    <small>
                      Only revealed to verified EV owners with an approved
                      booking inside the arrival window.
                    </small>
                  </label>
                  <button
                    className="button secondary"
                    type="button"
                    onClick={(event) => {
                      const form = event.currentTarget.form;
                      if (!navigator.geolocation) {
                        setError("Enter the charger coordinates manually.");
                        return;
                      }
                      navigator.geolocation.getCurrentPosition(
                        ({ coords }) => {
                          if (!form) return;
                          (
                            form.elements.namedItem("lat") as HTMLInputElement
                          ).value = coords.latitude.toFixed(6);
                          (
                            form.elements.namedItem("lng") as HTMLInputElement
                          ).value = coords.longitude.toFixed(6);
                          setError("");
                          setToast(
                            "Coordinates filled. Confirm this is your charger location.",
                          );
                        },
                        () =>
                          setError(
                            "Location unavailable. Enter the coordinates manually.",
                          ),
                        { enableHighAccuracy: true, timeout: 12000 },
                      );
                    }}
                  >
                    <MapPin size={16} /> Use my position at the charger
                  </button>
                  <div className="form-grid">
                    <label>
                      Latitude
                      <input
                        name="lat"
                        type="number"
                        step="any"
                        min="-90"
                        max="90"
                        required
                      />
                    </label>
                    <label>
                      Longitude
                      <input
                        name="lng"
                        type="number"
                        step="any"
                        min="-180"
                        max="180"
                        required
                      />
                    </label>
                    <label>
                      Connector
                      <select name="connector">
                        <option>Type 2</option>
                        <option>CCS2</option>
                        <option>Bharat AC</option>
                      </select>
                    </label>
                    <label>
                      Power (kW)
                      <input
                        name="kw"
                        type="number"
                        min="0.1"
                        max="350"
                        step="0.1"
                        defaultValue="7.4"
                        required
                      />
                    </label>
                    <label>
                      Price (₹/kWh)
                      <input
                        name="price"
                        type="number"
                        min="1"
                        max="100"
                        step="0.01"
                        defaultValue="9"
                        required
                      />
                    </label>
                    <label className="checkbox">
                      <input name="solar" type="checkbox" />
                      <span>Rooftop solar installed</span>
                    </label>
                    <label>
                      Opening hour · IST
                      <input
                        name="open_hour"
                        type="number"
                        min="0"
                        max="22"
                        defaultValue="8"
                        required
                      />
                    </label>
                    <label>
                      Closing hour · IST
                      <input
                        name="close_hour"
                        type="number"
                        min="1"
                        max="23"
                        defaultValue="20"
                        required
                      />
                    </label>
                  </div>
                  <label>
                    Arrival instructions
                    <textarea
                      name="instructions"
                      maxLength={500}
                      placeholder="Parking bay number, gate buzzer, cable notes"
                    />
                  </label>

                  <div className="sec-checklist-box">
                    <strong>Mandatory Residential Safety Checklist</strong>
                    <label className="sec-consent-check">
                      <input
                        type="checkbox"
                        name="checklist_no_living_access"
                        required
                      />
                      <span>
                        Visitors do not need access to private living areas.
                      </span>
                    </label>
                    <label className="sec-consent-check">
                      <input
                        type="checkbox"
                        name="checklist_visitor_suitable"
                        required
                      />
                      <span>
                        The charging area is safe and suitable for visitor
                        access.
                      </span>
                    </label>
                    <label className="sec-consent-check">
                      <input
                        type="checkbox"
                        name="checklist_permission_confirmed"
                        required
                      />
                      <span>
                        I have property/society permission to offer this
                        facility.
                      </span>
                    </label>
                    <label className="sec-consent-check">
                      <input
                        type="checkbox"
                        name="checklist_instructions_accurate"
                        required
                      />
                      <span>
                        Entry and parking instructions are accurate.
                      </span>
                    </label>
                    <label>
                      Electrical safety status
                      <select
                        name="checklist_electrical_safety"
                        defaultValue="satisfied"
                      >
                        <option value="satisfied">
                          Satisfied (dedicated breaker & earthing inspected)
                        </option>
                        <option value="awaiting_verification">
                          Awaiting professional verification
                        </option>
                      </select>
                    </label>
                  </div>

                  <div className="sec-photo-upload">
                    <label>
                      <span>
                        <Camera size={15} /> Private photos of designated
                        charging bay (up to 3, private until booking window)
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        multiple
                        onChange={async (e) => {
                          const files = Array.from(e.target.files || []).slice(
                            0,
                            3 - chargerPhotos.length,
                          );
                          try {
                            const converted = await Promise.all(
                              files.map(compressImageToDataUrl),
                            );
                            setChargerPhotos((prev) =>
                              [...prev, ...converted].slice(0, 3),
                            );
                          } catch (err: any) {
                            setError(err.message);
                          }
                        }}
                      />
                    </label>
                    {chargerPhotos.length > 0 && (
                      <div className="sec-photo-strip compact">
                        {chargerPhotos.map((src, i) => (
                          <div key={i} className="sec-photo-thumb">
                            <img src={src} alt={`Bay preview ${i + 1}`} />
                            <button
                              type="button"
                              aria-label="Remove photo"
                              onClick={() =>
                                setChargerPhotos((p) =>
                                  p.filter((_, idx) => idx !== i),
                                )
                              }
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {error && <p className="error">{error}</p>}
                  <button disabled={busy} className="button full">
                    Submit for review <ArrowRight size={17} />
                  </button>
                </form>
              </>
            )}

            {selected && (
              <>
                <span className="modal-icon">
                  <Plug size={25} />
                </span>
                <div className="eyebrow">REQUEST VERIFIED RESIDENTIAL ACCESS</div>
                <h2>{selected.name}</h2>
                <p>
                  <MapPin size={14} /> {selected.area} (approximate location)
                </p>
                <div className="reservation-specs">
                  <span>
                    {selected.kw} kW · {selected.connector} ·{" "}
                    {LOCATION_LABELS[selected.location_type || ""] ||
                      "Residential bay"}
                  </span>
                  <strong>{money(selected.price)}/kWh</strong>
                </div>
                {selected.solar === 1 && (
                  <p className="solar-note">
                    <Sun size={17} /> Host-reported solar. Session solar share
                    is not verified.
                  </p>
                )}

                {!isDriverFullyVerified ? (
                  <div className="sec-banner sec-banner--amber">
                    <ShieldCheck size={18} />
                    <div>
                      <strong>Secure Access verification required</strong>
                      <p>
                        Unverified EV owners can browse locations, but you must
                        verify your mobile and demo identity in Secure Access
                        before requesting a residential booking.
                      </p>
                      <button
                        className="button small"
                        onClick={() => {
                          setSelected(null);
                          go("security");
                        }}
                      >
                        Complete verification <ArrowRight size={14} />
                      </button>
                    </div>
                  </div>
                ) : vehicles.filter(
                    (v) =>
                      v.connector === selected.connector &&
                      v.verification_status === "verified",
                  ).length === 0 ? (
                  <>
                    <p>
                      Add a verified vehicle with a compatible{" "}
                      {selected.connector} connector to request this charger.
                    </p>
                    <button
                      className="button full"
                      onClick={() => {
                        setSelected(null);
                        openModal("vehicle");
                      }}
                    >
                      Register compatible vehicle
                    </button>
                  </>
                ) : (
                  <form
                    onSubmit={(e) => {
                      const d = formData(e);
                      act(async () => {
                        await api("/bookings", "POST", {
                          charger_id: selected.id,
                          vehicle_id: d.vehicle_id,
                          start_at: new Date(
                            d.start_at + ":00+05:30",
                          ).toISOString(),
                          end_at: new Date(
                            d.end_at + ":00+05:30",
                          ).toISOString(),
                        });
                        await refresh();
                        setSelected(null);
                        setPage("bookings");
                        setToast(
                          "Booking request sent! Awaiting homeowner approval.",
                        );
                      });
                    }}
                  >
                    <label>
                      Your verified vehicle
                      <select
                        name="vehicle_id"
                        value={compatibleVehicle?.id || ""}
                        onChange={(e) => setChosenVehicle(e.target.value)}
                      >
                        {vehicles
                          .filter(
                            (v) =>
                              v.connector === selected.connector &&
                              v.verification_status === "verified",
                          )
                          .map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} ({v.registration_number || "Verified"}) ·{" "}
                              {v.max_kw} kW
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Arrival · India Standard Time
                      <input
                        name="start_at"
                        type="datetime-local"
                        value={arrival}
                        onChange={(e) => setArrival(e.target.value)}
                        required
                      />
                    </label>
                    <label>
                      Departure · India Standard Time
                      <input
                        name="end_at"
                        type="datetime-local"
                        value={departure}
                        onChange={(e) => setDeparture(e.target.value)}
                        required
                      />
                    </label>
                    <p className="muted">
                      Available daily {selected.open_hour}:00–
                      {selected.close_hour}:00 IST. Homeowner reviews your
                      verified identity and vehicle details before confirming.
                    </p>
                    {slotError && <p className="error">{slotError}</p>}
                    {slots.length > 0 && (
                      <div className="reserved-slots group-head">
                        <strong>Held & reserved slots</strong>
                        {slots.slice(0, 8).map((s, i) => (
                          <small key={i}>
                            {date(s.start_at)} → {date(s.end_at)} IST (
                            {s.status === "pending_approval"
                              ? "pending request hold"
                              : "reserved"}
                            )
                          </small>
                        ))}
                      </div>
                    )}
                    <div className="info-panel compact">
                      <strong>
                        {estimatedKwh > 0
                          ? `Estimated maximum: ${money(estimatedKwh * selected.price)} · ${estimatedKwh.toFixed(1)} kWh`
                          : "Transparent session pricing"}
                      </strong>
                      <p>
                        Pending requests hold the slot temporarily until the
                        homeowner responds or the request expires.
                      </p>
                    </div>
                    {error && (
                      <p className="error" role="alert">
                        {error}
                      </p>
                    )}
                    <button className="button full" disabled={busy}>
                      {busy ? "Sending request…" : "Request charging booking"}
                      <ArrowRight size={17} />
                    </button>
                    <small className="privacy-note">
                      <ShieldCheck size={13} /> Exact residential address
                      unlocks 60 minutes before approved arrival.
                    </small>
                  </form>
                )}
              </>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmCfg?.open)}
        title={confirmCfg?.title || ""}
        message={confirmCfg?.message || ""}
        confirmLabel={confirmCfg?.confirmLabel || "Confirm"}
        danger={confirmCfg?.danger}
        withReason={confirmCfg?.withReason}
        reasonPlaceholder={confirmCfg?.reasonPlaceholder}
        busy={busy}
        error={error}
        onCancel={() => {
          setError("");
          setConfirmCfg(null);
        }}
        onConfirm={(reason) =>
          confirmCfg ? confirmCfg.onConfirm(reason) : Promise.resolve()
        }
      />

      <ReportModal
        open={reportOpen}
        defaults={reportDefaults}
        busy={busy}
        error={error}
        onClose={() => {
          setError("");
          setReportOpen(false);
        }}
        onSubmit={(payload) =>
          act(async () => {
            await api("/security/reports", "POST", payload);
            await refresh();
            setReportOpen(false);
            setToast("Safety report submitted to Trust & Safety.");
          })
        }
      />

      <ArrivalCheckInModal
        booking={checkInBooking}
        busy={busy}
        error={error}
        onClose={() => {
          setError("");
          setCheckInBooking(null);
        }}
        onRegenerate={(bookingId) =>
          act(async () => {
            await api(`/bookings/${bookingId}/regenerate-code`, "POST");
            await refresh();
            setToast("New arrival code generated and sent to driver.");
          })
        }
        onSubmit={(b, reading, code) =>
          act(async () => {
            await api(
              `/host/bookings/${b.id}/${b.status === "charging" ? "finish" : "start"}`,
              "POST",
              { reading, code },
            );
            await refresh();
            setCheckInBooking(null);
            setToast(
              b.status === "charging"
                ? "Session completed and statement saved."
                : "Driver arrival code verified. Charging started.",
            );
          })
        }
      />

      {user && (
        <BookingProtectionModal
          bookingId={protectionBookingId}
          user={user}
          api={api}
          busy={busy}
          onClose={() => setProtectionBookingId(null)}
          onChanged={async (msg) => {
            await refresh();
            setToast(msg);
          }}
          onOpenDispute={(bId, presetCat) => {
            setProtectionBookingId(null);
            setDisputeWizard({
              open: true,
              bookingId: bId,
              chargerLabel: "Booking #" + bId.slice(0, 8).toUpperCase(),
              presetCategory: presetCat,
            });
          }}
          onReportEmergency={(bId) => {
            setProtectionBookingId(null);
            setReportDefaults({
              booking_id: bId,
              category: "unsafe_facility",
            });
            setReportOpen(true);
          }}
        />
      )}

      <DisputeWizardModal
        open={disputeWizard.open}
        bookingId={disputeWizard.bookingId}
        chargerLabel={disputeWizard.chargerLabel}
        presetCategory={disputeWizard.presetCategory}
        api={api}
        onClose={() =>
          setDisputeWizard({ open: false, bookingId: "", chargerLabel: "" })
        }
        onSubmitted={async (refNo) => {
          await refresh();
          setPage("disputes");
          setToast(`Dispute ${refNo} submitted for Trust & Safety review.`);
        }}
      />

      <ChargerSafetyModal
        charger={safetyCharger}
        api={api}
        onClose={() => setSafetyCharger(null)}
        onSaved={async (msg) => {
          await refresh();
          setToast(msg);
        }}
      />

      {user && (
        <AccountSecurityModal
          open={accountSecOpen}
          user={user}
          api={api}
          onClose={() => setAccountSecOpen(false)}
          onChanged={async (msg) => {
            await refresh();
            setToast(msg);
          }}
          onLoggedOutAll={() => {
            setUser(null);
            setBookings([]);
            setVehicles([]);
            setNotifications([]);
            setSecurityDashboard(null);
            setPage("discover");
            setToast("Signed out of all active devices.");
          }}
        />
      )}

      <PasswordRecoveryModal
        open={recoveryOpen}
        api={api}
        onClose={() => setRecoveryOpen(false)}
        onRecovered={() => {
          setRecoveryOpen(false);
          setModal("login");
          setToast("Password reset complete. Sign in with your new password.");
        }}
      />

      <AvailabilityScheduleModal
        charger={scheduleCharger}
        api={api}
        onClose={() => setScheduleCharger(null)}
        onSaved={async (msg) => {
          await refresh();
          setToast(msg);
        }}
      />

      <DemoCheckoutModal
        bookingId={checkoutBookingId}
        api={api}
        onClose={() => setCheckoutBookingId(null)}
        onPaid={async (msg) => {
          await refresh();
          setToast(msg);
        }}
      />

      <BookingReviewModal
        target={reviewTarget}
        api={api}
        onClose={() => setReviewTarget(null)}
        onSubmitted={async (msg) => {
          await refresh();
          setToast(msg);
        }}
      />
    </div>
  );
}

function PageHeading({ eyebrow, title, text, action, actionText }: any) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      {action && (
        <button className="button" onClick={action}>
          <Plus size={17} />
          {actionText}
        </button>
      )}
    </div>
  );
}

function Empty({ icon: Icon, title, text, action, actionText }: any) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={32} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action && (
        <button className="button" onClick={action}>
          {actionText}
          <ArrowRight size={16} />
        </button>
      )}
    </div>
  );
}

function SignIn({ onClick }: any) {
  return (
    <Empty
      icon={ShieldCheck}
      title="A space of your own"
      text="Sign in to view your account and manage your charging."
      action={onClick}
      actionText="Sign in"
    />
  );
}

function Stat({ icon: Icon, label, value, detail }: any) {
  return (
    <div className="stat tile">
      <div className="stat-label">
        <span>{label}</span>
        <Icon size={20} />
      </div>
      <strong>{value}</strong>
      <p>{detail}</p>
    </div>
  );
}

function HostBookings({
  bookings,
  busy,
  onApprove,
  onReject,
  onCheckIn,
  onInspect,
  onDispute,
  onCancel,
  onReport,
  onBlock,
}: {
  bookings: HostBooking[];
  busy: boolean;
  onApprove: (b: HostBooking) => void;
  onReject: (b: HostBooking) => void;
  onCheckIn: (b: HostBooking) => void;
  onInspect: (b: HostBooking) => void;
  onDispute: (b: HostBooking) => void;
  onCancel: (b: HostBooking) => void;
  onReport: (b: HostBooking) => void;
  onBlock: (b: HostBooking) => void;
}) {
  const pendingRequests = bookings.filter(
    (b) => b.status === "pending_approval",
  );
  const otherBookings = bookings.filter(
    (b) => b.status !== "pending_approval",
  );

  if (!bookings.length) {
    return (
      <Empty
        icon={CalendarDays}
        title="Ready for your first request"
        text="Incoming EV driver requests will appear here for your approval."
      />
    );
  }

  return (
    <div className="sec-host-bookings">
      {pendingRequests.length > 0 && (
        <div className="sec-request-grid">
          {pendingRequests.map((b) => {
            const hours = Math.max(
              0.5,
              (Date.parse(b.end_at) - Date.parse(b.start_at)) / 3600000,
            );
            const estPaise = Math.round(
              hours * Math.min(b.charger_kw, b.vehicle_max_kw) * b.rate,
            );
            return (
              <article
                className="sec-card sec-request-card"
                key={b.id}
                aria-label={`Booking request from ${b.driver_name}`}
              >
                <div className="sec-card-head">
                  <div>
                    <span className="eyebrow">PENDING APPROVAL REQUEST</span>
                    <h3>{b.driver_name}</h3>
                    <small>{b.charger_name}</small>
                  </div>
                  <div className="sec-badge-stack">
                    <VerificationBadge
                      status={b.driver_identity_status}
                      isDemo={Boolean(b.driver_is_demo)}
                    />
                    {b.driver_mobile_verified === 1 && (
                      <span className="sec-badge sec-badge--blue">
                        <CheckCircle2 size={12} /> Mobile Verified
                      </span>
                    )}
                  </div>
                </div>

                <div className="sec-request-details">
                  <div>
                    <small>VEHICLE DETAILS</small>
                    <strong>
                      {b.manufacturer} {b.model} ({b.vehicle_type})
                    </strong>
                    <small className="mono">
                      {b.registration_number} · {b.vehicle_connector} ·{" "}
                      {b.vehicle_max_kw} kW
                    </small>
                    <VerificationBadge
                      status={b.vehicle_verification_status}
                      labelOverride="Format Verified (Not Gov/Vahan)"
                    />
                  </div>
                  <div>
                    <small>REQUESTED CHARGING TIME</small>
                    <strong>{date(b.start_at)}</strong>
                    <small>to {date(b.end_at)} IST</small>
                    {b.expires_at && (
                      <small className="muted">
                        Expires {date(b.expires_at)}
                      </small>
                    )}
                  </div>
                  <div>
                    <small>ESTIMATED MAX PRICE</small>
                    <strong>{money(estPaise)}</strong>
                    <small>{money(b.rate)}/kWh locked rate</small>
                  </div>
                </div>

                <div className="sec-request-actions">
                  <button
                    type="button"
                    className="button small"
                    disabled={busy}
                    onClick={() => onApprove(b)}
                  >
                    <Check size={14} /> Accept
                  </button>
                  <button
                    type="button"
                    className="button small secondary"
                    disabled={busy}
                    onClick={() => onReject(b)}
                  >
                    <X size={14} /> Reject
                  </button>
                  <button
                    type="button"
                    className="button small secondary"
                    disabled={busy}
                    onClick={() => onReport(b)}
                  >
                    <Flag size={14} /> Report
                  </button>
                  <button
                    type="button"
                    className="button small secondary"
                    disabled={busy}
                    onClick={() => onBlock(b)}
                  >
                    <Ban size={14} /> Block
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {otherBookings.length > 0 && (
        <div className="table-wrap card-section">
          <table>
            <thead>
              <tr>
                <th>Driver / Vehicle</th>
                <th>Arrival · IST</th>
                <th>Status</th>
                <th>Session value</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {otherBookings.map((b) => (
                <tr key={b.id}>
                  <td>
                    <strong>{b.driver_name}</strong>
                    <small>
                      {b.charger_name} · {b.registration_number || b.vehicle_name}
                    </small>
                  </td>
                  <td>{date(b.start_at)}</td>
                  <td>
                    <span className={"status " + b.status}>
                      {b.status.replace(/_/g, " ")}
                    </span>
                  </td>
                  <td>
                    {money(b.cost_paise || 0)}
                    <small>{b.source || "Not started"}</small>
                  </td>
                  <td>
                    <div className="inline-actions">
                      {["confirmed", "charging", "completed"].includes(
                        b.status,
                      ) && (
                        <button
                          className="button small secondary"
                          disabled={busy}
                          onClick={() => onInspect(b)}
                        >
                          <ShieldCheck size={13} /> Inspect
                        </button>
                      )}
                      {["confirmed", "charging"].includes(b.status) && (
                        <button
                          className="button small"
                          disabled={busy}
                          onClick={() => onCheckIn(b)}
                        >
                          {b.status === "confirmed"
                            ? "Verify & check in"
                            : "Finish session"}
                        </button>
                      )}
                      {["confirmed", "charging", "completed"].includes(
                        b.status,
                      ) && (
                        <button
                          className="button small secondary"
                          disabled={busy}
                          onClick={() => onDispute(b)}
                          title="Raise dispute"
                        >
                          <Scale size={13} />
                        </button>
                      )}
                      {b.status === "confirmed" && (
                        <button
                          className="button small secondary"
                          disabled={busy}
                          onClick={() => onCancel(b)}
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        className="button small secondary"
                        disabled={busy}
                        onClick={() => onReport(b)}
                        title="Report concern"
                      >
                        <Flag size={13} />
                      </button>
                      <button
                        className="button small secondary"
                        disabled={busy}
                        onClick={() => onBlock(b)}
                        title="Block driver"
                      >
                        <Ban size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
