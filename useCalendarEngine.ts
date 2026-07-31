import { useState, useCallback, useEffect, useRef } from "react";
import { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { Staff, Appointment, AppDragData, StaffWorkingHours } from "@/types";
import { Logger } from "@/lib/logger";
import { AppointmentsAPI } from "@/lib/api";
import { supabase } from "@/lib/supabase/client";
import { useBranch } from "@/contexts/BranchContext";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { transformAppointmentDTOToLegacy } from "@/lib/transformers";
import { formatDateKey } from "@/lib/date";
import type { AppointmentWithRelationsDTO } from "@/contracts/appointments/types";
import type { StaffTimeOffDTO } from "@/lib/api/staff-time-off";
import { useConfirm } from "@/components/ui/confirm-dialog";

// This hook abstracts the calendar state and logic
// verifying the new rule: "Calendar logic must live in dedicated hooks"
export function useCalendarEngine() {
  const { currentBranch, isLoading: isBranchLoading } = useBranch();
  const t = useTranslations("appointments");
  const commonT = useTranslations("common");
  const confirm = useConfirm();
  const [staff, setStaff] = useState<Staff[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [timeOff, setTimeOff] = useState<StaffTimeOffDTO[]>([]);
  const [activeAppointment, setActiveAppointment] =
    useState<Appointment | null>(null);
  const [isCalendarLoading, setIsCalendarLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [loadError, setLoadError] = useState(false);

  // Combined loading state
  const isLoading = isBranchLoading || isCalendarLoading;

  // State for Date & View
  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewMode, setViewMode] = useState<"day" | "week" | "month">("day");

  // Creation State
  const [isCreating, setIsCreating] = useState(false);
  const [creationData, setCreationData] = useState<{
    startTime?: string;
    resourceId?: string; // staffId or date string depending on view
    date?: string;
    anchorPosition?: { x: number; y: number }; // Screen coordinates for popover
  } | null>(null);
  const lastLoadKeyRef = useRef<string | null>(null);

  const normalizeStaffWorkingHours = (
    input: unknown,
  ): StaffWorkingHours | null => {
    if (!input || typeof input !== "object") {
      return null;
    }
    const source = input as Record<string, unknown>;
    const result: StaffWorkingHours = {};
    Object.entries(source).forEach(([day, value]) => {
      if (!value || typeof value !== "object") {
        return;
      }
      const v = value as Record<string, unknown>;
      const dayConfig: Record<string, string | boolean> = {};
      if (typeof v.start === "string") dayConfig.start = v.start;
      if (typeof v.end === "string") dayConfig.end = v.end;
      if (typeof v.isWorking === "boolean") dayConfig.isWorking = v.isWorking;
      if (typeof v.isOpen === "boolean") dayConfig.isOpen = v.isOpen;
      if (typeof v.openTime === "string") dayConfig.openTime = v.openTime;
      if (typeof v.closeTime === "string") dayConfig.closeTime = v.closeTime;
      if (Object.keys(dayConfig).length > 0) {
        result[day] = dayConfig;
      }
    });
    return Object.keys(result).length > 0 ? result : null;
  };

  const closeCreationModal = () => {
    setIsCreating(false);
    setCreationData(null);
  };

  const buildDateTimeFromLegacy = (dateStr: string, timeStr: string) => {
    const baseDate = new Date(dateStr);
    const parts = timeStr.trim().split(/[:\s]/);
    let hours = parseInt(parts[0] || "0", 10);
    const minutes = parseInt(parts[1] || "0", 10);
    const ampm = parts[2]?.toUpperCase();
    if (ampm === "PM" && hours < 12) hours += 12;
    if (ampm === "AM" && hours === 12) hours = 0;
    const result = new Date(baseDate);
    result.setHours(hours, minutes, 0, 0);
    return result;
  };

  const hasBreakConflict = (staffUuid: string, startAt: Date, endAt: Date) => {
    const bufferMinutes = 15;
    return timeOff.some((entry) => {
      if (entry.type !== "break") return false;
      if (entry.staff_id !== staffUuid) return false;
      const breakStart = new Date(entry.start_at);
      const breakEnd = new Date(entry.end_at);
      const bufferedStart = new Date(breakStart.getTime() - bufferMinutes * 60000);
      return bufferedStart < endAt && breakEnd > startAt;
    });
  };

  // Editing State
  const [editingAppointment, setEditingAppointment] =
    useState<Appointment | null>(null);

  const handleEditAppointment = (appointment: Appointment) => {
    setEditingAppointment(appointment);
    // Also set creation data populated for the modal
    setCreationData({
      startTime: appointment.startTime,
      resourceId: appointment.staffId.toString(),
      date: appointment.date,
    });
    // We reuse the creation flag or introduce a separate one?
    // Let's use isCreating=true but distinct state so passing 'appointment' lets SideSheet know mode.
    // Or just separate 'isEditing' state. Ideally we use the same sheet.
    // Let's toggle isCreating to true as well so the sheet opens.
    setIsCreating(true);
  };

  const closeEditModal = () => {
    setEditingAppointment(null);
    setIsCreating(false);
    setCreationData(null);
  };

  const openCreateAppointment = useCallback(() => {
    const now = new Date();
    const minutes = Math.round(now.getMinutes() / 15) * 15;
    const roundedHour = minutes === 60 ? now.getHours() + 1 : now.getHours();
    const roundedMinutes = minutes === 60 ? 0 : minutes;
    const startTime = `${roundedHour.toString().padStart(2, "0")}:${roundedMinutes.toString().padStart(2, "0")}`;

    setCreationData({
      startTime,
      date: formatDateKey(currentDate),
    });
    setIsCreating(true);
  }, [currentDate]);

  const handleAppointmentSaved = useCallback(
    (appointmentDto: AppointmentWithRelationsDTO) => {
      const legacyAppointment = transformAppointmentDTOToLegacy(appointmentDto);
      setAppointments((prev) => {
        const exists = prev.some((apt) => apt.uuid === appointmentDto.id);
        if (!exists) return [legacyAppointment, ...prev];
        return prev.map((apt) =>
          apt.uuid === appointmentDto.id ? legacyAppointment : apt,
        );
      });
    },
    [],
  );

  const handleCancelAppointment = async (appointment: Appointment) => {
    // 1. Optim istic Update
    const prevAppointments = [...appointments];
    setAppointments((prev) =>
      prev.map((a) =>
        a.id === appointment.id ? { ...a, status: "cancelled" } : a,
      ),
    );

    // 2. Persist
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("User not authenticated");

      if (!appointment.uuid) {
        Logger.warn("calendar", "cancel_missing_uuid", {});
        toast.error(t("actions.missing_uuid"));
        // Revert
        setAppointments(prevAppointments);
        return;
      }

      await AppointmentsAPI.cancelAppointment({
        appointmentId: appointment.uuid,
        cancellationReason: "Cancelled from Calendar View",
        cancelledBy: user.id,
      });
      Logger.info("calendar", "cancel_success", { id: appointment.uuid });
      toast.success(t("actions.cancel_success") || "Appointment cancelled");
    } catch (error) {
      Logger.error("calendar", "cancel_failed", { error });
      setAppointments(prevAppointments);
      toast.error(t("actions.update_failed"));
    }
  };

  const handleDeleteAppointment = async (appointment: Appointment) => {
    // 1. Confirmation
    const confirmed = await confirm({
      title: t("actions.delete_confirm"),
      confirmText: commonT("delete"),
      cancelText: commonT("cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;

    // 2. Optimistic Update
    const prevAppointments = [...appointments];
    setAppointments((prev) => prev.filter((a) => a.id !== appointment.id));

    // 3. Persist
    try {
      if (!appointment.uuid) {
        Logger.warn("calendar", "delete_missing_uuid", {});
        toast.error(t("actions.missing_uuid"));
        // Revert
        setAppointments(prevAppointments);
        return;
      }

      await AppointmentsAPI.deleteAppointment(appointment.uuid);
      Logger.info("calendar", "delete_success", { id: appointment.uuid });
      toast.success(t("actions.delete_success") || "Appointment deleted");
    } catch (error) {
      Logger.error("calendar", "delete_failed", { error });
      setAppointments(prevAppointments);
      toast.error(t("actions.delete_failed"));
    }
  };

  // ... rest of state

  // Fetch appointments from Supabase using AppointmentsAPI
  const loadAppointments = useCallback(
    async (options: { force?: boolean } = {}) => {
      if (isBranchLoading) return;

      if (!currentBranch) {
        setIsCalendarLoading(false);
        setLoadError(false);
        Logger.info("calendar", "load_appointments_skipped_no_branch", {});
        return;
      }

      try {
        setLoadError(false);
        // Don't set loading true if we are just refreshing data invisibly?
        // For initial load we want it, for realtime maybe not?
        // Let's keep it simple: if we are already seeing data, maybe don't flicker?
        // using isCalendarLoading helps show spinner on view change.
        // But for realtime insert, full spinner might be annoying.
        // Let's rely on standard flow for now.

        // NOTE: For better UX during realtime updates, we might want to avoid setting isCalendarLoading to true
        // if we already have appointments. But to stay consistent with 'loadAppointments' logic:
        // setIsCalendarLoading(true);

        // Let's toggle loading only if we are changing view/date context,
        // but here we are calling it from useEffect deps so standard behavior is fine.
        // Ideally we'd pass a 'silent' flag.

        let start = new Date(currentDate);
        let end = new Date(currentDate);

        // Calculate range based on view mode
        if (viewMode === "day") {
          start.setHours(0, 0, 0, 0);
          end.setHours(23, 59, 59, 999);
        } else if (viewMode === "week") {
          const day = start.getDay();
          start.setDate(currentDate.getDate() - day);
          start.setHours(0, 0, 0, 0);

          end = new Date(start);
          end.setDate(start.getDate() + 6);
          end.setHours(23, 59, 59, 999);
        } else if (viewMode === "month") {
          start.setDate(1);
          start.setHours(0, 0, 0, 0);
          end = new Date(start);
          end.setMonth(start.getMonth() + 1);
          end.setDate(0);
          end.setHours(23, 59, 59, 999);

          const year = currentDate.getFullYear();
          const month = currentDate.getMonth();
          const firstDay = new Date(year, month, 1);
          const startDayOfWeek = firstDay.getDay(); // 0-6
          start = new Date(firstDay);
          start.setDate(firstDay.getDate() - startDayOfWeek); // Back to Sunday
          end = new Date(start);
          end.setDate(start.getDate() + 42);
        }

        const loadKey = `${currentBranch.id}:${viewMode}:${start.toISOString()}:${end.toISOString()}`;
        if (!options.force && lastLoadKeyRef.current === loadKey) {
          Logger.debug("calendar", "load_appointments_skipped_duplicate", {
            loadKey,
          });
          return;
        }
        lastLoadKeyRef.current = loadKey;

        Logger.info("calendar", "load_appointments_start", {
          date: currentDate,
          branchId: currentBranch.id,
          rangeStart: start.toISOString(),
          rangeEnd: end.toISOString(),
          viewMode,
        });

        // Fetch using date range
        const appointmentsData =
          await AppointmentsAPI.getAppointmentsByDateRange({
            startDate: start,
            endDate: end,
            branchId: currentBranch.id,
          });

        // Fetch staff for the branch
        const { StaffAPI } = await import("@/lib/api/staff");
        const staffData = await StaffAPI.getBranchStaff(currentBranch.id);

        let calendarStaffData = staffData.filter(
          (s) => (s.role || "staff").toLowerCase() === "staff",
        );

        if (viewMode === "day") {
          try {
            const dayKey = [
              "sunday",
              "monday",
              "tuesday",
              "wednesday",
              "thursday",
              "friday",
              "saturday",
            ][currentDate.getDay()];
            const titleDayKey =
              dayKey.charAt(0).toUpperCase() + dayKey.slice(1);

            // Hide staff who are not working on this day (based on staff working_hours)
            calendarStaffData = calendarStaffData.filter((staffMember) => {
              const hours = staffMember.working_hours as
                | StaffWorkingHours
                | null
                | undefined;
              if (!hours) return true;
              const dayConfig = hours[dayKey] ?? hours[titleDayKey];
              if (!dayConfig) return true;
              if (dayConfig.isWorking === false) return false;
              // If explicit closed markers exist, treat as off
              if (dayConfig.start === "00:00" && dayConfig.end === "00:00") {
                return false;
              }
              return true;
            });

            const { StaffTimeOffAPI } = await import("@/lib/api/staff-time-off");
            const timeOff = await StaffTimeOffAPI.getBranchTimeOff({
              branchId: currentBranch.id,
              start,
              end,
            });
            setTimeOff(timeOff);

            const dayStart = new Date(currentDate);
            dayStart.setHours(0, 0, 0, 0);
            const dayEnd = new Date(currentDate);
            dayEnd.setHours(23, 59, 59, 999);

            const leaveStaffIds = new Set(
              timeOff
                .filter((item) => item.type === "leave")
                .filter((item) => {
                  const startAt = new Date(item.start_at);
                  const endAt = new Date(item.end_at);
                  return startAt < dayEnd && endAt > dayStart;
                })
                .map((item) => item.staff_id),
            );

            if (leaveStaffIds.size > 0) {
              calendarStaffData = calendarStaffData.filter(
                (staffMember) => !leaveStaffIds.has(staffMember.id),
              );
            }
          } catch (error) {
            Logger.error("calendar", "time_off_fetch_failed", { error });
            setTimeOff([]);
          }
        } else {
          setTimeOff([]);
        }

        // Transform DTOs to legacy types
        const { transformAppointmentsDTOToLegacy } =
          await import("@/lib/transformers");
        const legacyAppointments =
          transformAppointmentsDTOToLegacy(appointmentsData);

        // Transform StaffDTO to Legacy Staff
        const legacyStaff: Staff[] = calendarStaffData.map((s) => ({
          id: parseInt(s.id.split("-")[0], 16) || 0, // Temporary ID conversion
          uuid: s.id, // Original Supabase UUID
          user_id: s.user_id, // Map user_id for filtering
          name: s.name,
          role: s.role,
          status: "available",
          image: s.avatar_url || "/placeholder-avatar.png",
          color: "purple",
          email: s.email,
          phone: s.phone_number,
          working_hours: normalizeStaffWorkingHours(s.working_hours),
        }));

        setStaff(legacyStaff);
        setAppointments(legacyAppointments);

        Logger.info("calendar", "load_appointments_success", {
          count: appointmentsData.length,
          staffCount: legacyStaff.length,
        });
      } catch (err) {
        Logger.error("calendar", "load_appointments_failed", { error: err });
        setStaff([]);
        setAppointments([]);
        setLoadError(true);
      } finally {
        // setIsCalendarLoading(false);
        // Handled by calling specific setters mostly?
        // But we have a state, let's keep it consistent in usage sites.
      }
    },
    [currentDate, currentBranch, isBranchLoading, viewMode],
  );

  const retryLoad = useCallback(() => {
    setIsCalendarLoading(true);
    setLoadError(false);
    return loadAppointments({ force: true }).finally(() =>
      setIsCalendarLoading(false),
    );
  }, [loadAppointments]);

  const refreshAppointments = useCallback(() => {
    return loadAppointments({ force: true }).catch((err) => {
      console.error("Silent refresh failed", err);
    });
  }, [loadAppointments]);

  // Initial Load Effect
  useEffect(() => {
    setIsCalendarLoading(true);
    loadAppointments().finally(() => setIsCalendarLoading(false));
  }, [loadAppointments]);

  // Real-time Subscription Effect
  useEffect(() => {
    if (!currentBranch) return;

    Logger.info("calendar", "realtime_subscription_init", {
      branchId: currentBranch.id,
    });

    const setRealtimeAuth = async () => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (token) {
        supabase.realtime.setAuth(token);
      }
      return token ?? null;
    };

    const { data: authListener } = supabase.auth.onAuthStateChange(
      async (_event, session) => {
        const token = session?.access_token;
        if (token) {
          try {
            supabase.realtime.setAuth(token);
            if (channel) {
              supabase.removeChannel(channel);
              channel = null;
            }
            channel = createChannel();
          } catch (error) {
            Logger.warn("calendar", "realtime_set_auth_failed", { error });
          }
        }
      },
    );

    let channel: ReturnType<typeof supabase.channel> | null = null;
    let isActive = true;

    const createChannel = () =>
      supabase
        .channel("appointments-realtime")
        .on(
          "postgres_changes",
          {
            event: "*", // INSERT, UPDATE, DELETE
            schema: "public",
            table: "appointments",
            filter: `branch_id=eq.${currentBranch.id}`,
          },
          async (payload) => {
            const newRecord = payload.new as { id: any } | null;
            const oldRecord = payload.old as { id: any } | null;

            Logger.info("calendar", "realtime_event_received", {
              event: payload.eventType,
              id: newRecord?.id || oldRecord?.id,
            });

            // Handle DELETE
            if (payload.eventType === "DELETE" && oldRecord) {
              const deletedId = oldRecord.id;

              setAppointments((prev) =>
                prev.filter((a) => {
                  // Check if payload.old.id matches a.id (numeric) or a.uuid (string)
                  // Payload.old.id is likely the Primary Key value.
                  return (
                    String(a.id) !== String(deletedId) && a.uuid !== deletedId
                  );
                }),
              );
              return;
            }

            // Handle INSERT & UPDATE
            if (!newRecord || !newRecord.id) return;

            try {
              setIsSyncing(true);
              // We need to fetch the full appointment with relations (services, clients, etc.)
              // to properly render it on the calendar card
              const appointmentDto = await AppointmentsAPI.getAppointmentById(
                newRecord.id,
              );

              if (!appointmentDto) {
                // Might have been deleted immediately or RLS hidden
                return;
              }

              const legacyAppointment =
                transformAppointmentDTOToLegacy(appointmentDto);

              setAppointments((prev) => {
                if (payload.eventType === "INSERT") {
                  // Check if already exists (optimistic update or duplicate event)
                  const exists = prev.some(
                    (a) => a.uuid === legacyAppointment.uuid,
                  );
                  if (exists) {
                    // Update it just in case
                    return prev.map((a) =>
                      a.uuid === legacyAppointment.uuid
                        ? legacyAppointment
                        : a,
                    );
                  }
                  return [...prev, legacyAppointment];
                } else {
                  // UPDATE
                  return prev.map((a) =>
                    a.uuid === legacyAppointment.uuid ? legacyAppointment : a,
                  );
                }
              });
            } catch (err) {
              Logger.error("calendar", "realtime_fetch_failed", {
                error: err,
                id: newRecord.id,
              });
            } finally {
              setIsSyncing(false);
            }
          },
        )
        .subscribe((status) => {
          Logger.info("calendar", "realtime_subscription_status", { status });
        });

    void (async () => {
      try {
        const token = await setRealtimeAuth();
        if (!isActive) return;
        if (!token) {
          Logger.warn("calendar", "realtime_auth_missing", {});
          return;
        }
      } catch (error) {
        Logger.warn("calendar", "realtime_set_auth_failed", { error });
        return;
      }

      channel = createChannel();
    })();

    return () => {
      Logger.info("calendar", "realtime_subscription_cleanup", {});
      isActive = false;
      authListener?.subscription?.unsubscribe();
      if (channel) {
        supabase.removeChannel(channel);
      }
    };
  }, [currentBranch]);

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const data = active.data.current as AppDragData["current"];
    if (data?.type === "Appointment" && data.appointment) {
      setActiveAppointment(data.appointment);
    } else {
      setActiveAppointment(null);
    }
  };

  const getStartTimeMinutes = (startTime: string) => {
    const timeParts = startTime.split(/[:\s]/);
    let hours = parseInt(timeParts[0] || "0", 10);
    const minutes = parseInt(timeParts[1] || "0", 10);
    if (startTime.includes("PM") && hours < 12) hours += 12;
    if (startTime.includes("AM") && hours === 12) hours = 0;
    return hours * 60 + minutes;
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveAppointment(null);

    if (!over) return;

    const activeData = active.data.current as AppDragData["current"];
    const overData = over.data.current as AppDragData["current"];

    if (activeData?.timeOff && activeData.type === "Break") {
      if (!overData?.staffId) return;
      const entry = activeData.timeOff;
      const newStaffId = overData.staffId;

      const activeRect = active.rect.current.translated;
      const overRect = over.rect;
      let newStartTimeMinutes = null;

      if (activeRect && overRect) {
        const offsetY = activeRect.top - overRect.top;
        const pixelsPerMinute = 20 / 15;
        const rawMinutes = offsetY / pixelsPerMinute;
        const snap = 15;
        newStartTimeMinutes = Math.round(rawMinutes / snap) * snap;
      }

      const startAt = new Date(entry.start_at);
      const endAt = new Date(entry.end_at);
      const durationMinutes = Math.max(
        15,
        Math.round((endAt.getTime() - startAt.getTime()) / 60000),
      );
      const currentStartMinutes =
        startAt.getHours() * 60 + startAt.getMinutes();
      const resolvedStartMinutes =
        newStartTimeMinutes ?? currentStartMinutes;

      if (
        entry.staff_id === staff.find((s) => s.id === newStaffId)?.uuid &&
        resolvedStartMinutes === currentStartMinutes
      ) {
        return;
      }

      const clampedStartMinutes = Math.max(
        0,
        Math.min(resolvedStartMinutes, 1440 - durationMinutes),
      );
      const dateStr = formatDateKey(currentDate);
      const dayStart = new Date(`${dateStr}T00:00:00`);
      const newStart = new Date(
        dayStart.getTime() + clampedStartMinutes * 60000,
      );
      const newEnd = new Date(
        newStart.getTime() + durationMinutes * 60000,
      );

      const targetStaff = staff.find((s) => s.id === newStaffId);
      if (!targetStaff?.uuid) return;

      (async () => {
        try {
          const { StaffTimeOffAPI } = await import("@/lib/api/staff-time-off");
          const updated = await StaffTimeOffAPI.updateTimeOff({
            id: entry.id,
            staffId: targetStaff.uuid,
            startAt: newStart.toISOString(),
            endAt: newEnd.toISOString(),
          });
          setTimeOff((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item)),
          );
        } catch (error) {
          Logger.error("calendar", "break_move_failed", { error });
          toast.error(t("actions.update_failed"));
        }
      })();

      return;
    }

    if (!activeData?.appointment) return;

    const appointmentId = activeData.appointment.id;
    const currentStartMinutes = getStartTimeMinutes(
      activeData.appointment.startTime,
    );
    const snappedCurrentStartMinutes =
      Math.round(currentStartMinutes / 15) * 15;

    // Day Column Drop (Week View)
    if (overData?.date) {
      const newDate = overData.date;
      const currentDateIso =
        activeData.appointment.date || formatDateKey(currentDate);
      // Calculate time offset logic same as Day View
      const activeRect = active.rect.current.translated;
      const overRect = over.rect;
      let newStartTimeMinutes = null;

      if (activeRect && overRect) {
        const offsetY = activeRect.top - overRect.top;
        // PIXELS_PER_MINUTE = 20 / 15
        const pixelsPerMinute = 20 / 15;
        const rawMinutes = offsetY / pixelsPerMinute;
        const snap = 15;

        newStartTimeMinutes = Math.round(rawMinutes / snap) * snap;
      }

      const resolvedStartMinutes =
        newStartTimeMinutes ?? snappedCurrentStartMinutes;
      if (
        newDate === currentDateIso &&
        resolvedStartMinutes === snappedCurrentStartMinutes
      ) {
        return;
      }

      const confirmed = await confirm({
        title: t("actions.move_confirm"),
        confirmText: commonT("confirm"),
        cancelText: commonT("cancel"),
      });
      if (!confirmed) return;

      // Move appointment to new Date (and potentially new time)
      moveAppointmentDate(appointmentId, newDate, newStartTimeMinutes);
      return;
    }

    // Staff Column Drop (Day View)
    if (overData?.staffId) {
      const newStaffId = overData.staffId;

      const activeRect = active.rect.current.translated;
      const overRect = over.rect;
      let newStartTimeMinutes = null;

      if (activeRect && overRect) {
        const offsetY = activeRect.top - overRect.top;
        // PIXELS_PER_MINUTE = 20 / 15 = 1.333
        // minutes = pixels / (20/15) = pixels * 0.75
        const pixelsPerMinute = 20 / 15;
        const rawMinutes = offsetY / pixelsPerMinute;
        const snap = 15;

        newStartTimeMinutes = Math.round(rawMinutes / snap) * snap;
      }

      if (appointmentId && newStaffId) {
        const resolvedStartMinutes =
          newStartTimeMinutes ?? snappedCurrentStartMinutes;
        if (
          newStaffId === activeData.appointment.staffId &&
          resolvedStartMinutes === snappedCurrentStartMinutes
        ) {
          return;
        }

        const confirmed = await confirm({
          title: t("actions.move_confirm"),
          confirmText: commonT("confirm"),
          cancelText: commonT("cancel"),
        });
        if (!confirmed) return;

        moveAppointment(appointmentId, newStaffId, newStartTimeMinutes);
      }
    }
  };

  const moveAppointmentDate = (
    appointmentId: number,
    newDateIso: string,
    newStartTimeMinutes: number | null,
  ) => {
    setAppointments((prev) =>
      prev.map((apt) => {
        if (apt.id === appointmentId) {
          let finalStartTime = apt.startTime;
          if (newStartTimeMinutes !== null) {
            const clampedMinutes = Math.max(
              0,
              Math.min(newStartTimeMinutes, 1440 - 15),
            );
            const hours = Math.floor(clampedMinutes / 60);
            const mins = clampedMinutes % 60;
            const ampm = hours >= 12 ? "PM" : "AM";
            const displayInfo =
              hours > 12 ? hours - 12 : hours === 0 ? 12 : hours;
            const minStr = mins.toString().padStart(2, "0");
            finalStartTime = `${displayInfo}:${minStr} ${ampm}`;
          }

          return {
            ...apt,
            startTime: finalStartTime,
            date: newDateIso, // Updated: Now correctly updating date
          };
        }
        return apt;
      }),
    );
  };

  const handlePrevDate = useCallback(() => {
    setCurrentDate((prev) => {
      const newDate = new Date(prev);
      if (viewMode === "month") {
        newDate.setMonth(prev.getMonth() - 1);
      } else {
        newDate.setDate(prev.getDate() - 1);
      }
      return newDate;
    });
  }, [viewMode]);

  const handleNextDate = useCallback(() => {
    setCurrentDate((prev) => {
      const newDate = new Date(prev);
      if (viewMode === "month") {
        newDate.setMonth(prev.getMonth() + 1);
      } else {
        newDate.setDate(prev.getDate() + 1);
      }
      return newDate;
    });
  }, [viewMode]);

  const getWeekDays = useCallback(() => {
    const start = new Date(currentDate);
    const day = start.getDay(); // 0 (Sunday)
    // Assume week starts on Sunday
    const firstDay = new Date(currentDate);
    firstDay.setDate(currentDate.getDate() - day);

    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(firstDay);
      d.setDate(firstDay.getDate() + i);
      days.push(d);
    }
    return days;
  }, [currentDate]);

  const getMonthDays = useCallback(() => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const firstDayOfMonth = new Date(year, month, 1);
    const lastDayOfMonth = new Date(year, month + 1, 0);
    const startDayOfWeek = firstDayOfMonth.getDay(); // 0-6

    const days: Date[] = [];

    // Add padding days from prev month
    for (let i = startDayOfWeek; i > 0; i--) {
      const d = new Date(year, month, 1 - i);
      days.push(d);
    }

    // Add current month days
    for (let i = 1; i <= lastDayOfMonth.getDate(); i++) {
      days.push(new Date(year, month, i));
    }

    // Add filling days from next month to complete 42 cells
    const remaining = 42 - days.length;
    for (let i = 1; i <= remaining; i++) {
      days.push(new Date(year, month + 1, i));
    }

    return days;
  }, [currentDate]);

  const handleResize = async (appointmentId: number, newDuration: number) => {
    // 1. Optimistic Update
    const prevAppointments = [...appointments];
    const targetApt = appointments.find((a) => a.id === appointmentId);
    if (!targetApt) return;

    const getEndTimeFromStart = (
      startTime: string,
      durationMinutes: number,
    ) => {
      const parts = startTime.trim().split(/[:\s]/);
      let hours = parseInt(parts[0] || "0", 10);
      const minutes = parseInt(parts[1] || "0", 10);
      const ampm = parts[2]?.toUpperCase();
      if (ampm === "PM" && hours < 12) hours += 12;
      if (ampm === "AM" && hours === 12) hours = 0;
      const totalMinutes = (hours * 60 + minutes + durationMinutes) % (24 * 60);
      const endHours = Math.floor(totalMinutes / 60)
        .toString()
        .padStart(2, "0");
      const endMins = (totalMinutes % 60).toString().padStart(2, "0");
      return `${endHours}:${endMins}:00`;
    };

    const updatedEndTime = getEndTimeFromStart(
      targetApt.startTime,
      newDuration,
    );

    setAppointments((prev) =>
      prev.map((apt) =>
        apt.id === appointmentId
          ? { ...apt, duration: newDuration, endTime: updatedEndTime }
          : apt,
      ),
    );

    // 2. Persist to DB
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("User not authenticated");

      if (!targetApt.uuid) {
        Logger.warn("calendar", "resize_missing_uuid", {});
        toast.error(t("actions.missing_uuid"));
        return;
      }

      const dateStr = targetApt.date || formatDateKey(currentDate);
      const startAt = buildDateTimeFromLegacy(dateStr, targetApt.startTime);
      const endAt = new Date(startAt.getTime() + newDuration * 60000);
      const staffMember = staff.find((s) => s.id === targetApt.staffId);
      if (staffMember?.uuid && hasBreakConflict(staffMember.uuid, startAt, endAt)) {
        toast.error(t("actions.staff_unavailable"));
        setAppointments(prevAppointments);
        return;
      }

      Logger.info("calendar", "resize_start", {
        id: targetApt.uuid,
        newDuration,
      });

      await AppointmentsAPI.updateAppointmentDuration({
        appointmentId: targetApt.uuid,
        startTime: targetApt.startTime,
        duration: newDuration,
        updatedBy: user.id,
      });
      Logger.info("calendar", "resize_success", {
        id: targetApt.uuid,
        newDuration,
      });
      toast.success(t("actions.resize_success"));
    } catch (error) {
      Logger.error("calendar", "resize_failed", { error });
      // Revert
      setAppointments(prevAppointments);
      const errorMessage = String((error as any)?.message || "");
      if (errorMessage.includes("STAFF_TIME_OFF_CONFLICT")) {
        toast.error(t("actions.staff_unavailable"));
      } else {
        toast.error(t("actions.resize_failed"));
      }
    }
  };
  // ...

  // handleGenericMove for internal usage if needed, or keep separate

  // ...

  const moveAppointment = async (
    appointmentId: number,
    newStaffId: number,
    newStartTimeMinutes: number | null,
  ) => {
    // 1. Capture Previous State for Revert
    const prevAppointments = [...appointments];
    const targetApt = appointments.find((a) => a.id === appointmentId);
    if (!targetApt) return;

    // 2. Optimistic Update (Visual)
    let optimisticNewStartTime = targetApt.startTime;

    setAppointments((prev) =>
      prev.map((apt) => {
        if (apt.id === appointmentId) {
          const newStaff = staff.find((s) => s.id === newStaffId);
          const color = apt.color;
          const borderColor = apt.borderColor;
          const textColor = apt.textColor;

          let finalStartTime = apt.startTime;
          if (newStartTimeMinutes !== null) {
            const clampedMinutes = Math.max(
              0,
              Math.min(newStartTimeMinutes, 1440 - 15),
            );
            const hours = Math.floor(clampedMinutes / 60);
            const mins = clampedMinutes % 60;
            const ampm = hours >= 12 ? "PM" : "AM";
            const displayInfo =
              hours > 12 ? hours - 12 : hours === 0 ? 12 : hours;
            const minStr = mins.toString().padStart(2, "0");
            finalStartTime = `${displayInfo}:${minStr} ${ampm}`;
          }
          optimisticNewStartTime = finalStartTime;

          return {
            ...apt,
            staffId: newStaffId,
            startTime: finalStartTime,
            color,
            borderColor,
            textColor,
            // Note: moveAppointment (Day View) doesn't typically change date unless we drag across midnight or allow it.
            // But existing logic implies Day View implies same date.
          };
        }
        return apt;
      }),
    );

    // ... DB Persist logic below

    // 3. Persist to DB
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("User not authenticated");

      if (!targetApt.uuid) {
        Logger.warn("calendar", "move_missing_uuid", {});
        toast.error(t("actions.missing_uuid"));
        return;
      }

      Logger.info("calendar", "move_start", { id: targetApt.uuid });

      const baseDateStr = targetApt.date || formatDateKey(currentDate);
      const baseDate = new Date(baseDateStr);

      // Parse New Start Time
      const timeParts = optimisticNewStartTime.split(/[:\s]/);
      let hours = parseInt(timeParts[0]);
      if (optimisticNewStartTime.includes("PM") && hours < 12) hours += 12;
      if (optimisticNewStartTime.includes("AM") && hours === 12) hours = 0;
      const minutes = parseInt(timeParts[1]);

      const startDate = new Date(baseDate);
      startDate.setHours(hours, minutes, 0, 0);
      const endDate = new Date(
        startDate.getTime() + targetApt.duration * 60000,
      );

      const targetStaff = staff.find((s) => s.id === newStaffId);
      if (targetStaff?.uuid && hasBreakConflict(targetStaff.uuid, startDate, endDate)) {
        toast.error(t("actions.staff_unavailable"));
        setAppointments(prevAppointments);
        return;
      }

      let didUpdateDates = false;
      let didUpdateStaff = false;

      // Update Dates
      if (
        newStartTimeMinutes !== null &&
        optimisticNewStartTime !== targetApt.startTime
      ) {
        Logger.debug("calendar", "move_update_dates", {
          startDate,
          endDate,
          startIso: startDate.toISOString(),
          endIso: endDate.toISOString(),
          optimisticNewStartTime,
          targetStartTime: targetApt.startTime,
        });
        await AppointmentsAPI.updateAppointmentDates({
          appointmentId: targetApt.uuid,
          startDate,
          endDate,
          updatedBy: user.id,
        });
        didUpdateDates = true;
        Logger.info("calendar", "move_update_dates_success", {
          id: targetApt.uuid,
        });
      }

      // Update Staff
      if (newStaffId !== targetApt.staffId) {
        Logger.info("calendar", "move_update_staff_start", {
          id: targetApt.uuid,
          newStaffId,
        });
        // Find staff UUID
        const newStaff = staff.find((s) => s.id === newStaffId);
        if (newStaff && newStaff.uuid) {
          await AppointmentsAPI.updateAppointmentStaff({
            appointmentId: targetApt.uuid,
            staffId: newStaff.uuid,
            updatedBy: user.id,
          });
          didUpdateStaff = true;
          Logger.info("calendar", "move_update_staff_success", {
            id: targetApt.uuid,
            staffId: newStaff.uuid,
          });
        } else {
          Logger.warn("calendar", "move_update_staff_missing_uuid", {
            newStaffId,
          });
          toast.error(t("actions.update_failed"));
        }
      }

      if (didUpdateDates && didUpdateStaff) {
        toast.success(t("actions.move_success"));
      } else if (didUpdateDates) {
        toast.success(t("actions.move_time_success"));
      } else if (didUpdateStaff) {
        toast.success(t("actions.move_staff_success"));
      }
    } catch (err) {
      Logger.error("calendar", "move_failed", { error: err });
      // Revert
      setAppointments(prevAppointments);
      const errorMessage = String((err as any)?.message || "");
      if (errorMessage.includes("STAFF_TIME_OFF_CONFLICT")) {
        toast.error(t("actions.staff_unavailable"));
      } else {
        toast.error(t("actions.update_failed"));
      }
    }
  };

  const handleBreakResize = async (
    entry: StaffTimeOffDTO,
    newDurationMinutes: number,
  ) => {
    try {
      const startAt = new Date(entry.start_at);
      const dayStart = new Date(startAt);
      dayStart.setHours(0, 0, 0, 0);
      const clampedDuration = Math.max(15, newDurationMinutes);
      const maxDuration = 1440 - (startAt.getHours() * 60 + startAt.getMinutes());
      const finalDuration = Math.min(clampedDuration, maxDuration);
      const newEnd = new Date(startAt.getTime() + finalDuration * 60000);

      const { StaffTimeOffAPI } = await import("@/lib/api/staff-time-off");
      const updated = await StaffTimeOffAPI.updateTimeOff({
        id: entry.id,
        endAt: newEnd.toISOString(),
      });
      setTimeOff((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (error) {
      Logger.error("calendar", "break_resize_failed", { error });
      toast.error(t("actions.update_failed"));
    }
  };

  const handleBreakDelete = async (entry: StaffTimeOffDTO) => {
    const confirmed = await confirm({
      title: t("actions.delete_confirm"),
      confirmText: commonT("delete"),
      cancelText: commonT("cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    try {
      const { StaffTimeOffAPI } = await import("@/lib/api/staff-time-off");
      await StaffTimeOffAPI.deleteTimeOff(entry.id);
      setTimeOff((prev) => prev.filter((item) => item.id !== entry.id));
      toast.success(t("actions.delete_success"));
    } catch (error) {
      Logger.error("calendar", "break_delete_failed", { error });
      toast.error(t("actions.delete_failed"));
    }
  };

  const addTimeOff = (entry: StaffTimeOffDTO) => {
    setTimeOff((prev) => {
      const exists = prev.some((item) => item.id === entry.id);
      if (exists) {
        return prev.map((item) => (item.id === entry.id ? entry : item));
      }
      return [entry, ...prev].sort((a, b) =>
        b.start_at.localeCompare(a.start_at),
      );
    });
  };

  const removeTimeOff = (id: string) => {
    setTimeOff((prev) => prev.filter((item) => item.id !== id));
  };

  const handleSlotClick = (
    resourceId: string,
    time: string,
    dateStr?: string,
    anchor?: { x: number; y: number },
  ) => {
    prepareSlot(resourceId, time, dateStr, anchor);
    setIsCreating(true);
  };

  const prepareSlot = (
    resourceId: string,
    time: string,
    dateStr?: string,
    anchor?: { x: number; y: number },
  ) => {
    setCreationData({
      startTime: time,
      resourceId,
      date: dateStr || formatDateKey(currentDate),
      anchorPosition: anchor,
    });
  };

  const openCreationFromSlot = () => {
    if (!creationData) return;
    setIsCreating(true);
  };

  return {
    staff,
    appointments,
    timeOff,
    activeAppointment,
    isLoading,
    isSyncing,
    loadError,
    currentDate,
    viewMode,
    isCreating, // New
    creationData, // New
    setViewMode,
    handlePrevDate,
    handleNextDate,
    handleDragStart,
    handleDragEnd,
    setCurrentDate,
    getWeekDays,
    getMonthDays,
    handleSlotClick, // New
    prepareSlot,
    openCreationFromSlot,
    handleResize, // New
    handleBreakResize,
    handleBreakDelete,
    addTimeOff,
    removeTimeOff,
    closeCreationModal, // New
    handleAppointmentSaved,
    openCreateAppointment,
    // Editing
    editingAppointment,
    handleEditAppointment,
    closeEditModal,
    handleCancelAppointment,
    handleDeleteAppointment,
    retryLoad,
    refreshAppointments,
  };
}
