const paths = {
  today:
    "M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z",
  daily:
    "m3 6 1.6 1.6L8 4m-5 8 1.6 1.6L8 10m-5 8 1.6 1.6L8 16M11 6h10m-10 6h10m-10 6h10",
  todo: "M20 12v6a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h8M8 11l4 4 9-11",
  gift: "M3 9h18v4H3zM5 13v8h14v-8M12 9v12m0-12C2 9 5 0 9 4q2 2 3 5c10 0 7-9 3-5q-2 2-3 5Z",
  calendar:
    "M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3ZM8 3v4m8-4v4M3 10h18M8 14h.1m4 0h.1m4 0h.1M8 17h.1m4 0h.1",
  settings:
    "M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm6 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  sync: "M3 10a9 9 0 0 1 15-4l3 3m0-5v5h-5M21 14a9 9 0 0 1-15 4l-3-3m0 5v-5h5",
  cake: "M3 21h18M4 21v-9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9M4 15q2 3 4 0 2-3 4 0 2 3 4 0 2-3 4 0M8 7V5m4 2V3m4 4V5",
  heart: "M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6Z",
  plus: "M12 4v16M4 12h16",
  help: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.5 9a2.5 2.5 0 0 1 4.8.8c0 1.7-2.3 2.1-2.3 3.4m0 3.3h.01",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
