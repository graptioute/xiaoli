<script setup lang="ts">
import type { HTMLAttributes, Ref } from "vue"
import { defaultDocument, useEventListener, useMediaQuery, useVModel } from "@vueuse/core"
import { cn } from "cn"
import { TooltipProvider } from "reka-ui"
import { computed, ref } from "vue"
import {
  provideSidebarContext,
  SIDEBAR_COOKIE_MAX_AGE,
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_KEYBOARD_SHORTCUT,
  SIDEBAR_MOBILE_BREAKPOINT,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_ICON,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STORAGE_KEY,
} from "./utils"

const props = withDefaults(defineProps<{
  defaultOpen?: boolean
  open?: boolean
  defaultWidth?: number
  minWidth?: number
  maxWidth?: number
  class?: HTMLAttributes["class"]
}>(), {
  defaultOpen: !defaultDocument?.cookie.includes(`${SIDEBAR_COOKIE_NAME}=false`),
  open: undefined,
  defaultWidth: SIDEBAR_WIDTH_DEFAULT,
  minWidth: SIDEBAR_WIDTH_MIN,
  maxWidth: SIDEBAR_WIDTH_MAX,
})

const emits = defineEmits<{
  "update:open": [open: boolean]
}>()

const isMobile = useMediaQuery(`(max-width: ${SIDEBAR_MOBILE_BREAKPOINT - 1}px)`)
const openMobile = ref(false)

const open = useVModel(props, "open", emits, {
  defaultValue: props.defaultOpen ?? false,
  passive: (props.open === undefined) as false,
}) as Ref<boolean>

function clampWidth(value: number): number {
  const effectiveMax = typeof window !== "undefined"
    ? Math.max(props.minWidth, Math.min(props.maxWidth, Math.floor(window.innerWidth * 0.45)))
    : props.maxWidth
  return Math.round(Math.min(effectiveMax, Math.max(props.minWidth, value)))
}

function loadInitialWidth(): number {
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)
      const parsed = saved ? Number.parseFloat(saved) : Number.NaN
      if (Number.isFinite(parsed)) {
        return clampWidth(parsed)
      }
    } catch {
      // ignore storage errors
    }
  }
  return clampWidth(props.defaultWidth)
}

const width = ref(loadInitialWidth())
const isResizing = ref(false)

function setWidth(value: number) {
  width.value = clampWidth(value)
}

function setIsResizing(value: boolean) {
  isResizing.value = value
}

function persistWidth() {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width.value))
  } catch {
    // ignore storage errors
  }
}

function resetWidth() {
  width.value = clampWidth(props.defaultWidth)
  persistWidth()
}

useEventListener("resize", () => {
  width.value = clampWidth(width.value)
})

function setOpen(value: boolean) {
  open.value = value // emits('update:open', value)

  // This sets the cookie to keep the sidebar state.
  document.cookie = `${SIDEBAR_COOKIE_NAME}=${open.value}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`
}

function setOpenMobile(value: boolean) {
  openMobile.value = value
}

// Helper to toggle the sidebar.
function toggleSidebar() {
  return isMobile.value ? setOpenMobile(!openMobile.value) : setOpen(!open.value)
}

useEventListener("keydown", (event: KeyboardEvent) => {
  if (event.key === SIDEBAR_KEYBOARD_SHORTCUT && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    toggleSidebar()
  }
})

// We add a state so that we can do data-state="expanded" or "collapsed".
// This makes it easier to style the sidebar with Tailwind classes.
const state = computed(() => open.value ? "expanded" : "collapsed")

provideSidebarContext({
  state,
  open,
  setOpen,
  isMobile,
  openMobile,
  setOpenMobile,
  toggleSidebar,
  width,
  minWidth: props.minWidth,
  maxWidth: props.maxWidth,
  isResizing,
  setWidth,
  setIsResizing,
  resetWidth,
  persistWidth,
})
</script>

<template>
  <TooltipProvider :delay-duration="0">
    <div
      data-slot="sidebar-wrapper"
      :style="{
        '--sidebar-width': `${width}px`,
        '--sidebar-width-icon': SIDEBAR_WIDTH_ICON,
      }"
      :class="cn('group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex min-h-svh w-full', props.class)"
      v-bind="$attrs"
    >
      <slot />
    </div>
  </TooltipProvider>
</template>
