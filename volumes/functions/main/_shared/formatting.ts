export function formatAppointmentDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;

  return new Intl.DateTimeFormat("ar-EG", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

export function formatAppointmentTime(
  dateValue: string,
  timeValue: string,
): string {
  const datePart = dateValue.split("T")[0];
  const hasZone = /[zZ]|[+-]\d{2}:\d{2}$/.test(timeValue);
  const parsed = new Date(
    hasZone ? `${datePart}T${timeValue}` : `${datePart}T${timeValue}Z`,
  );
  if (Number.isNaN(parsed.getTime())) return timeValue;

  const parts = new Intl.DateTimeFormat("ar-EG", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  }).formatToParts(parsed);

  const hour = parts.find((part) => part.type === "hour")?.value ?? timeValue;
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  const dayPeriodRaw =
    parts.find((part) => part.type === "dayPeriod")?.value ?? "";

  const dayPeriod = dayPeriodRaw === "ص"
    ? "صباحا"
    : dayPeriodRaw === "م"
    ? "مساء"
    : dayPeriodRaw || "صباحا";

  const timeLabel = minute === "00" ? hour : `${hour}:${minute}`;
  return `الساعة ${timeLabel} ${dayPeriod}`;
}
