<!--
  - SPDX-FileCopyrightText: 2019 Nextcloud GmbH and Nextcloud contributors
  - SPDX-License-Identifier: AGPL-3.0-or-later
-->

<template>
	<NcAppContent paneConfigKey="note" :showDetails="showNoteDetails" @update:showDetails="hideNote">
		<template #list>
			<NcAppContentList class="content-list">
				<div class="content-list__search">
					<div class="content-list__actions">
						<NcButton variant="primary" :disabled="creatingNote || loadingTemplates" @click="onNewNote">
							<template #icon>
								<PlusIcon :size="20" />
							</template>
							{{ t('notes', 'New note') }}
						</NcButton>
					</div>
				</div>

				<template v-for="(group, idx) in groupedNotes" :key="idx">
					<NotesCaption v-if="group.timeslot"
						:key="group.timeslot"
						:name="group.timeslot"
					/>
					<NotesList
						:notes="group.notes"
						:showCategoryTitle="category === null || searching"
						@noteSelected="onNoteSelected"
						@noteDeleted="onNoteDeleted"
					/>
				</template>
				<NcEmptyContent v-if="searching && displayedNotes.length === 0"
					:name="t('notes', 'No results found')"
					:description="t('notes', 'No note matches this search.')"
				>
					<template #icon>
						<MagnifyIcon :size="20" />
					</template>
				</NcEmptyContent>

				<div
					v-show="displayedNotes.length != filteredNotes.length"
					ref="endOfNotesLabel"
					class="loading-label"
				>
					{{ t('notes', 'Loading …') }}
				</div>
			</NcAppContentList>
		</template>

		<NcAppContentDetails>
			<Note v-if="showNoteDetails" :noteId="noteId" @noteDeleted="onNoteDeleted" />
			<Welcome v-else-if="isFirstRun" />
			<NcEmptyContent v-else :name="emptyDetailsName">
				<template #icon>
					<NoteTextOutlineIcon :size="44" />
				</template>
			</NcEmptyContent>
		</NcAppContentDetails>
	</NcAppContent>

	<!--
		Outside the panes: on a narrow screen only one of them is rendered at a
		time, and the button that opens this sits in the list, so a picker
		belonging to the note pane never reaches the screen it was asked for.
	-->
	<TemplatePicker v-if="templatePickerOpen"
		:templates="templates"
		:creating="creatingNote"
		@close="templatePickerOpen = false"
		@select="onTemplateSelected"
	/>
</template>

<script>

import { showError } from '@nextcloud/dialogs'
import NcAppContent from '@nextcloud/vue/components/NcAppContent'
import NcAppContentDetails from '@nextcloud/vue/components/NcAppContentDetails'
import NcAppContentList from '@nextcloud/vue/components/NcAppContentList'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcEmptyContent from '@nextcloud/vue/components/NcEmptyContent'
import MagnifyIcon from 'vue-material-design-icons/Magnify.vue'
import NoteTextOutlineIcon from 'vue-material-design-icons/NoteTextOutline.vue'
import PlusIcon from 'vue-material-design-icons/Plus.vue'
import Note from './Note.vue'
import NotesCaption from './NotesCaption.vue'
import NotesList from './NotesList.vue'
import TemplatePicker from './TemplatePicker.vue'
import Welcome from './Welcome.vue'
import logger from '../Logger.js'
import { createNote } from '../NotesService.js'
import store from '../store.js'
import { fetchNoteTemplates, fetchTemplateContent } from '../TemplateService.js'
import { categoryLabel, categoryRoute, isInCategory, keepCategory } from '../Util.js'

export default {
	name: 'NotesView',

	components: {
		NcAppContent,
		NcAppContentList,
		NcAppContentDetails,
		NcButton,
		NcEmptyContent,
		Note,
		NotesList,
		NotesCaption,
		MagnifyIcon,
		NoteTextOutlineIcon,
		PlusIcon,
		TemplatePicker,
		Welcome,
	},

	props: {
		// Empty on the welcome route, which renders the list with no note open.
		noteId: {
			type: String,
			default: '',
		},
	},

	emits: [
		'noteDeleted',
	],

	data() {
		return {
			timeslots: [],
			monthFormat: new Intl.DateTimeFormat(OC.getLanguage(), { month: 'long', year: 'numeric' }),
			lastYear: new Date(new Date().getFullYear() - 1, 0),
			showFirstNotesOnly: true,
			showNote: true,
			creatingNote: false,
			templates: [],
			templatePickerOpen: false,
			loadingTemplates: false,
		}
	},

	computed: {
		searching() {
			return store.app.searchText !== ''
		},

		category() {
			return store.notes.getSelectedCategory()
		},

		smart() {
			return store.notes.getSelectedSmart()
		},

		note() {
			const noteId = Number.parseInt(this.noteId, 10)
			return Number.isFinite(noteId) ? store.notes.getNote(noteId) : null
		},

		noteCategory() {
			return this.note?.category ?? null
		},

		filteredNotes() {
			return store.notes.getFilteredNotes()
		},

		/* Whether the details pane holds a note, which is also what a narrow
		   screen swaps to: everything else the pane can show - the welcome, or a
		   line saying why it is empty - explains the list rather than replacing
		   it, and taking the list away would take the New note button with it.

		   A reload restores the route's note and the stored category together, so
		   a note from somewhere else can arrive already selected without the
		   category ever changing for the watcher to catch it. Asking here rather
		   than hiding it on an event also waits for the notes to arrive. */
		/* A note on its way out is dropped from the pane: the rich editor holds
		   a Text session on it, and a session whose file is deleted underneath
		   reports that the editing session expired. */
		showNoteDetails() {
			return this.showNote && !!this.note && !this.note.deleting && isInCategory(this.note.category, this.category)
		},

		/* Nothing anywhere and nothing chosen: the app has never been used.
		   With nothing stored it opens on all notes, which selects nothing, so
		   a genuine first run still arrives here - while somebody who has made
		   a category has acted, and is told their category is empty rather
		   than that they have never written anything. */
		isFirstRun() {
			return store.notes.numNotes() === 0 && this.category === null
		},

		emptyDetailsName() {
			if (this.searching) {
				return t('notes', 'No notes found')
			}
			if (this.filteredNotes.length === 0) {
				return t('notes', 'No notes in this category')
			}
			return t('notes', 'Select a note')
		},

		displayedNotes() {
			if (this.filteredNotes.length > 40 && this.showFirstNotesOnly) {
				return this.filteredNotes.slice(0, 30)
			} else {
				return this.filteredNotes
			}
		},

		// group notes by time (when nothing is selected) or by category
		groupedNotes() {
			/* Search results come from everywhere, so a heading for when a note
			   was last touched says nothing useful about why it is in the list.
			   Each row carries its category instead. */
			if (this.searching) {
				return [{ notes: this.displayedNotes }]
			}
			if (this.category === null && this.smart === null) {
				return this.displayedNotes.reduce((g, note) => {
					const timeslot = this.getTimeslotFromNote(note)
					if (g.length === 0 || g[g.length - 1].timeslot !== timeslot) {
						g.push({ timeslot, notes: [] })
					}
					g[g.length - 1].notes.push(note)
					return g
				}, [])
			} else {
				return this.displayedNotes.reduce((g, note) => {
					if (g.length === 0 || g[g.length - 1].category !== note.category) {
						g.push({ category: note.category, notes: [] })
					}
					g[g.length - 1].notes.push(note)
					return g
				}, [])
			}
		},
	},

	watch: {
		category() {
			this.showFirstNotesOnly = true
			this.hideVisibleNoteOutsideSelectedCategory()
		},

		noteId() {
			this.showNote = true
			this.updateVisibleNoteSelection()
		},

		noteCategory() {
			this.updateVisibleNoteSelection()
		},

		showNote() {
			this.updateVisibleNoteSelection()
		},

	},

	created() {
		this.updateTimeslots()
		this.updateVisibleNoteSelection()
		setInterval(this.updateTimeslots, 1000 * 60)
	},

	mounted() {
		this.setupEndOfNotesObserver()
	},

	beforeUnmount() {
		this.endOfNotesObserver.disconnect()
		this.clearVisibleNoteSelection()
	},

	methods: {
		clearVisibleNoteSelection() {
			if (store.notes.getSelectedNote() !== null) {
				store.notes.setSelectedNote(null)
			}
		},

		updateVisibleNoteSelection() {
			const noteId = Number.parseInt(this.noteId, 10)
			if (!this.showNote || !Number.isFinite(noteId)) {
				this.clearVisibleNoteSelection()
				return
			}

			if (store.notes.getSelectedNote() !== noteId) {
				store.notes.setSelectedNote(noteId)
			}
		},

		hideVisibleNoteOutsideSelectedCategory() {
			if (!this.showNote || !this.note) {
				return
			}

			const selectedCategory = store.notes.getSelectedCategory()
			if (!isInCategory(this.note.category, selectedCategory)) {
				this.showNote = false
			}
		},

		updateTimeslots() {
			const now = new Date()
			// define the time groups we want to allow
			this.timeslots = [
				{ t: new Date(now.getFullYear(), now.getMonth(), now.getDate()), l: t('notes', 'Today') },
				{ t: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1), l: t('notes', 'Yesterday') },
				{ t: new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()), l: t('notes', 'This week') },
				{ t: new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() - 7), l: t('notes', 'Last week') },
				{ t: new Date(now.getFullYear(), now.getMonth(), 1), l: t('notes', 'This month') },
				{ t: new Date(now.getFullYear(), now.getMonth() - 1, 1), l: t('notes', 'Last month') },
			]
		},

		categoryTitle(category) {
			return categoryLabel(category)
		},

		getTimeslotFromNote(note) {
			if (note.favorite) {
				return ''
			}
			const t = note.modified * 1000
			const timeslot = this.timeslots.find((timeslot) => t >= timeslot.t.getTime())
			if (timeslot !== undefined) {
				return timeslot.l
			} else if (t >= this.lastYear) {
				return this.monthFormat.format(new Date(t))
			} else {
				return new Date(t).getFullYear().toString()
			}
		},

		setupEndOfNotesObserver() {
			this.endOfNotesObserver = new IntersectionObserver((entries) => {
				if (entries[0].isIntersecting) {
					this.showFirstNotesOnly = false
				}
			})
			this.$nextTick(() => {
				this.endOfNotesObserver.observe(this.$refs.endOfNotesLabel)
			})
		},

		onCategorySelected(category) {
			this.$router.push(categoryRoute(this.$route, category)).catch(() => {})
		},

		async onNewNote() {
			if (this.creatingNote || this.loadingTemplates || this.templatePickerOpen) {
				return
			}

			this.loadingTemplates = true
			try {
				this.templates = await fetchNoteTemplates()
			} finally {
				this.loadingTemplates = false
			}

			if (this.templates.length === 0) {
				this.createNoteFromTemplate(null)
				return
			}
			this.templatePickerOpen = true
		},

		onTemplateSelected(template) {
			this.createNoteFromTemplate(template)
		},

		createNoteFromTemplate(template) {
			if (this.creatingNote) {
				return
			}
			this.creatingNote = true

			this.templateContent(template)
				.then((content) => createNote(store.notes.getSelectedCategory(), '', content))
				.then((note) => {
					this.templatePickerOpen = false
					this.$router.push({
						name: 'note',
						params: { noteId: note.id.toString() },
						query: keepCategory(this.$route, { new: null }),
					})
				})
				.catch(() => {
					// createNote() reports its own failures
				})
				.finally(() => {
					this.creatingNote = false
				})
		},

		/**
		 * @param {object|null} template chosen template, null for a blank note
		 * @return {Promise<string>} the new note's initial content
		 */
		async templateContent(template) {
			if (!template) {
				return ''
			}
			try {
				return await fetchTemplateContent(template.templateId)
			} catch (error) {
				logger.error('Reading the note template has failed', { error })
				showError(t('notes', 'Could not read the template. Creating an empty note instead.'))
				return ''
			}
		},

		hideNote() {
			this.showNote = false
		},

		onNoteDeleted(note) {
			this.$emit('noteDeleted', note)
		},

		onNoteSelected() {
			this.showNote = true
		},
	},
}
</script>

<style lang="scss" scoped>
.content-list {
	padding: 0 4px;
	height: 100%;
	overflow-y: auto;
}

.content-list__search {
	padding: var(--app-navigation-padding);
	padding-inline-start: 50px;
	position: sticky;
	top: 0;
	background-color: var(--color-main-background-translucent);
	z-index: 1;

	input {
		width: 100%;
	}
}

.content-list__actions {
	display: flex;
	margin-bottom: 6px;
}

.content-list__actions :deep(.button-vue) {
	width: 100%;
	justify-content: center;
}

.content-list__search-more {
	.button {
		margin: auto;
	}
}

.app-content-details {
	height: 100%;
	overflow: auto;
}

/* In the mobile layout a navigation toggle is laid out above this pane as an
   ordinary block, so a pane told to be the full height of its parent ends up
   exactly that button's height below the bottom of the window - and the
   editor's toolbar, which sits at the bottom of the pane, goes with it. It can
   then only be brought into view by overscrolling, and springs back the moment
   you let go.

   The breakpoint is Nextcloud's own: above it there is no toggle in the flow
   and the pane is right as it stands, which is why a tablet turned on its side
   never showed this. */
@media (max-width: 1024px) {
	.app-content-details {
		height: calc(100% - var(--default-clickable-area));
	}
}

.loading-label {
	color: var(--color-text-lighter);
	text-align: center;
}

.loading-label::before {
	content: ' ';
	height: 16px;
	width: 16px;
	display: inline-block;
	border-radius: 100%;
	-webkit-animation: rotate 0.8s infinite linear;
	animation: rotate 0.8s infinite linear;
	-webkit-transform-origin: center;
	-ms-transform-origin: center;
	transform-origin: center;
	border: 2px solid var(--color-loading-light);
	border-top-color: var(--color-loading-dark);
	vertical-align: top;
	margin-inline-end: 5px;
}
</style>
