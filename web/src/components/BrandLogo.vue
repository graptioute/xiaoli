<script lang="ts" setup>
import { useId } from 'vue'

withDefaults(
	defineProps<{
		variant?: 'watermark' | 'brand'
	}>(),
	{
		variant: 'watermark'
	}
)

const gradId = useId()
</script>

<template>
	<svg
		:class="
      variant === 'watermark'
        ? 'text-foreground transition-colors duration-300 hover:text-primary'
        : 'text-primary'
    "
		aria-hidden="true"
		fill="none"
		viewBox="0 0 64 64"
		xmlns="http://www.w3.org/2000/svg"
	>
		<defs>
			<linearGradient :id="gradId" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="4" y2="60">
				<template v-if="variant === 'watermark'">
					<stop offset="0%" stop-color="currentColor" stop-opacity="0.52"/>
					<stop offset="50%" stop-color="currentColor" stop-opacity="0.34"/>
					<stop offset="100%" stop-color="currentColor" stop-opacity="0.18"/>
				</template>
				<template v-else>
					<stop offset="0%" stop-color="var(--primary)" stop-opacity="1"/>
					<stop offset="100%" stop-color="var(--primary)" stop-opacity="0.82"/>
				</template>
			</linearGradient>
		</defs>

		<!-- 四瓣海棠外轮廓 -->
		<path
			:stroke="`url(#${gradId})`"
			d="M 16.75 16.75 A 15.5 15.5 0 0 1 47.25 16.75 A 15.5 15.5 0 0 1 47.25 47.25 A 15.5 15.5 0 0 1 16.75 47.25 A 15.5 15.5 0 0 1 16.75 16.75 Z"
			fill="none"
			stroke-linejoin="round"
			stroke-width="2.6"
		/>

		<!-- 枝干与分叉 -->
		<path
			:stroke="`url(#${gradId})`"
			d="M 24.8 16.4 C 28.4 16.0 31.6 18.2 32.0 22.8 C 32.3 26.2 32.1 29.8 32.0 33.6"
			fill="none"
			stroke-linecap="round"
			stroke-width="2.2"
		/>
		<path
			:stroke="`url(#${gradId})`"
			d="M 31.8 23.4 C 27.2 24.2 23.6 26.4 21.4 29.8"
			fill="none"
			stroke-linecap="round"
			stroke-width="2.0"
		/>
		<path
			:stroke="`url(#${gradId})`"
			d="M 32.2 24.4 C 36.8 25.0 40.4 26.8 42.6 29.8"
			fill="none"
			stroke-linecap="round"
			stroke-width="2.0"
		/>

		<!-- 神经枝干节点（起枝点与三分叉枢纽） -->
		<circle
			:stroke="`url(#${gradId})`"
			cx="24.8"
			cy="16.4"
			fill="var(--background)"
			r="1.9"
			stroke-width="1.5"
		/>
		<circle
			:stroke="`url(#${gradId})`"
			cx="32.0"
			cy="23.6"
			fill="var(--background)"
			r="2.0"
			stroke-width="1.5"
		/>

		<!-- 右上舒展叶片 -->
		<path
			:fill="`url(#${gradId})`"
			d="M 32.6 19.0 C 36.2 15.6 41.8 16.2 45.2 20.4 C 41.0 22.2 36.0 21.8 32.6 19.0 Z"
		/>

		<!-- 左右侧荔枝 -->
		<path
			:fill="`url(#${gradId})`"
			d="M 21.4 30.2 C 17.6 29.8 14.6 32.8 15.0 37.2 C 15.4 40.8 17.8 43.8 20.6 43.8 C 22.8 43.8 24.6 41.8 24.6 38.2 C 24.6 34.4 23.6 30.6 21.4 30.2 Z"
			opacity="0.82"
		/>
		<path
			:fill="`url(#${gradId})`"
			d="M 42.6 30.2 C 46.4 29.8 49.4 32.8 49.0 37.2 C 48.6 40.8 46.2 43.8 43.4 43.8 C 41.2 43.8 39.4 41.8 39.4 38.2 C 39.4 34.4 40.4 30.6 42.6 30.2 Z"
			opacity="0.82"
		/>

		<!-- 中央主荔枝 -->
		<path
			:fill="`url(#${gradId})`"
			d="M 32.0 34.2 C 28.0 33.0 25.4 36.2 25.8 41.0 C 26.2 45.8 29.2 50.0 32.0 50.0 C 34.8 50.0 37.8 45.8 38.2 41.0 C 38.6 36.2 36.0 33.0 32.0 34.2 Z"
		/>
		<!-- 中央荔枝负空间 AI 星芒核心 -->
		<path
			d="M 32.0 37.4 Q 32.0 41.6 36.2 41.6 Q 32.0 41.6 32.0 45.8 Q 32.0 41.6 27.8 41.6 Q 32.0 41.6 32.0 37.4 Z"
			fill="var(--background)"
			fill-opacity="0.92"
		/>

		<!-- 对角凹角 AI 星芒装饰 -->
		<path
			:fill="`url(#${gradId})`"
			d="M 53.5 4.0 Q 53.5 10.5 60.0 10.5 Q 53.5 10.5 53.5 17.0 Q 53.5 10.5 47.0 10.5 Q 53.5 10.5 53.5 4.0 Z"
		/>
		<path
			:fill="`url(#${gradId})`"
			d="M 10.5 50.0 Q 10.5 53.5 14.0 53.5 Q 10.5 53.5 10.5 57.0 Q 10.5 53.5 7.0 53.5 Q 10.5 53.5 10.5 50.0 Z"
		/>
	</svg>
</template>
