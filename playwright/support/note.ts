/**
 * SPDX-FileCopyrightText: 2026 Nextcloud GmbH and Nextcloud contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test'

import { expect, request as playwrightRequest } from '@playwright/test'
import { e2eBaseUrl } from '../e2e-server.mjs'
import { NoteEditor } from './sections/NoteEditor.ts'

export function uniqueTitle(prefix: string, testInfo: TestInfo): string {
	return `Playwright ${prefix} ${testInfo.parallelIndex}-${Date.now()}`
}

function apiUser(): string {
	return process.env.NC_USER ?? 'admin'
}

/**
 * Run some API calls on a request context with an empty cookie jar.
 *
 * A context carrying a Nextcloud session cookie is answered as a session
 * request, and WebDAV then refuses it for want of a CSRF token however good the
 * Authorization header is. A context of its own keeps that header the only
 * thing authenticating these calls.
 *
 * @param work what to do with the context
 * @return whatever the work returns
 */
async function onOwnContext<T>(work: (api: APIRequestContext) => Promise<T>): Promise<T> {
	const api = await playwrightRequest.newContext({
		baseURL: e2eBaseUrl(),
	})
	try {
		return await work(api)
	} finally {
		await api.dispose()
	}
}

function apiHeaders(): Record<string, string> {
	const password = process.env.NC_PASS ?? 'admin'
	return { Authorization: `Basic ${Buffer.from(`${apiUser()}:${password}`).toString('base64')}` }
}

/**
 * Create a note and rewrite it through WebDAV until it has one version per
 * given revision. Writing goes around the app on purpose, so the note keeps its
 * file name instead of being retitled from the changed content.
 *
 * @param revisions The contents to write, oldest first
 * @return The id of the created note
 */
export async function createNoteRevisions(revisions: string[]): Promise<number> {
	expect(revisions.length, 'revisions to write').toBeGreaterThan(0)

	return onOwnContext(async (request) => {
		const created = await request.post('/index.php/apps/notes/api/v1/notes', {
			headers: apiHeaders(),
			data: { content: revisions[0] },
		})
		expect(created.ok(), 'creating the note').toBeTruthy()

		const note = await created.json()
		const path = note.internalPath.split('/').map(encodeURIComponent).join('/')

		for (const content of revisions.slice(1)) {
			// recent versions are thinned out to one per two seconds
			await new Promise((resolve) => setTimeout(resolve, 3500))
			const written = await request.put(`/remote.php/dav/files/${apiUser()}${path}`, {
				headers: apiHeaders(),
				data: content,
			})
			expect(written.ok(), `writing a revision (HTTP ${written.status()})`).toBeTruthy()
		}

		return note.id as number
	})
}

/**
 * Write a note's whole content, the way the app's own API does.
 *
 * For content that has to name the note's own attachment folder, which is not
 * known until the note exists.
 *
 * @param noteId The note to write
 * @param content The markdown to write into it
 */
export async function setNoteContent(noteId: number, content: string): Promise<void> {
	await onOwnContext(async (request) => {
		const response = await request.put(`/index.php/apps/notes/api/v1/notes/${noteId}`, {
			headers: apiHeaders(),
			data: { content },
		})
		expect(response.ok(), `writing note ${noteId} (HTTP ${response.status()})`).toBeTruthy()
	})
}

/**
 * Remove every category folder left behind in the notes folder.
 *
 * Deleting a note does not take its category with it, so a run that files
 * notes in categories would otherwise hand its folders to the next one.
 *
 * @see onOwnContext for why this does not use the page's own context
 */
async function removeCategoryFolders(): Promise<void> {
	return onOwnContext(async (request) => {
		const root = `/remote.php/dav/files/${apiUser()}/Notes/`
		const listing = await request.fetch(root, {
			method: 'PROPFIND',
			headers: { ...apiHeaders(), Depth: '1' },
		})
		if (listing.status() === 404) {
			return
		}
		expect(listing.ok(), 'listing the notes folder').toBeTruthy()

		const hrefs = [...(await listing.text()).matchAll(/<[a-z]*:?href>([^<]*)<\/[a-z]*:?href>/gi)]
			.map((match) => match[1])
		for (const href of hrefs) {
			// The folders one level down, never the notes folder itself.
			if (!href.endsWith('/') || decodeURIComponent(href) === root) {
				continue
			}
			const deletion = await request.delete(href, { headers: apiHeaders() })
			expect(deletion.ok(), `deleting category folder ${href}`).toBeTruthy()
		}
	})
}

/**
 * Remove every note, on a request context of its own.
 *
 * @see onOwnContext for why these calls do not use the page's own context
 */
export async function deleteAllNotesVia(): Promise<void> {
	await onOwnContext(async (request) => {
		const headers = apiHeaders()
		const response = await request.get('/index.php/apps/notes/api/v1/notes', { headers })
		expect(response.ok()).toBeTruthy()

		for (const note of await response.json()) {
			const deletion = await request.delete(`/index.php/apps/notes/api/v1/notes/${note.id}`, { headers })
			expect(deletion.ok(), `deleting note ${note.id}`).toBeTruthy()
		}
	})

	await removeCategoryFolders()
}

/**
 * Create a note through the API, on a request context of its own.
 *
 * @param category The category to file it in
 * @param title The note's title
 * @param body Text to put under the title
 * @return The id of the created note
 */
/**
 * An attachment's bytes, fetched from the server the way the app fetches them.
 *
 * @param noteId The note the attachment belongs to
 * @param path The attachment's path, e.g. `.attachments.12/photo.png`
 * @return The file's bytes
 */
export async function noteAttachment(noteId: number, path: string): Promise<Buffer> {
	return onOwnContext(async (request) => {
		const response = await request.get(`/index.php/apps/notes/api/v1.4/attachment/${noteId}?path=${encodeURIComponent(path)}`, { headers: apiHeaders() })
		expect(response.ok(), `reading ${path} of note ${noteId}`).toBeTruthy()
		return await response.body()
	})
}

/**
 * Overwrite an attachment's bytes, through the same route the canvas saves by.
 *
 * @param noteId The note the attachment belongs to
 * @param name The attachment's file name, e.g. `ink-abc.png`
 * @param body The bytes to leave there
 */
export async function replaceNoteAttachment(noteId: number, name: string, body: Buffer): Promise<void> {
	await onOwnContext(async (request) => {
		const response = await request.post(`/index.php/apps/notes/notes/${noteId}/attachment?replace=1`, {
			headers: { ...apiHeaders(), 'OCS-APIRequest': 'true' },
			multipart: { file: { name, mimeType: 'image/png', buffer: body } },
		})
		expect(response.ok(), `replacing ${name} of note ${noteId}`).toBeTruthy()
	})
}

/**
 * Delete an attachment the way the app's own API does.
 *
 * @param noteId The note the attachment belongs to
 * @param path The attachment's path, e.g. `.attachments.12/photo.png`
 */
export async function deleteNoteAttachment(noteId: number, path: string): Promise<void> {
	await onOwnContext(async (request) => {
		const response = await request.delete(`/index.php/apps/notes/api/v1.4/attachment/${noteId}?path=${encodeURIComponent(path)}`, { headers: apiHeaders() })
		expect(response.ok(), `deleting ${path} of note ${noteId}`).toBeTruthy()
	})
}

/**
 * What a note holds on disk, read through the API.
 *
 * @param noteId The note to read
 * @return Its content
 */
export async function noteContent(noteId: number): Promise<string> {
	return onOwnContext(async (request) => {
		const response = await request.get(`/index.php/apps/notes/api/v1/notes/${noteId}`, { headers: apiHeaders() })
		expect(response.ok(), `reading note ${noteId}`).toBeTruthy()
		return (await response.json() as { content: string }).content
	})
}

export async function createNoteViaRequest(category: string, title: string, body = ''): Promise<number> {
	return onOwnContext(async (request) => {
		const response = await request.post('/index.php/apps/notes/api/v1/notes', {
			headers: apiHeaders(),
			data: { category, title, content: `# ${title}\n\n${body}` },
		})
		expect(response.ok(), `creating note in "${category}"`).toBeTruthy()
		return (await response.json() as { id: number }).id
	})
}

/**
 * Switch the editor the app renders: `rich`, `edit` or `preview`.
 *
 * Takes the isolated `request` fixture rather than `page.request`, whose basic
 * auth would replace the session cookie the browser is logged in with.
 *
 * @param request The request fixture to use
 * @param mode The editor mode to switch to
 */
export async function setNoteMode(request: APIRequestContext, mode: string): Promise<void> {
	const response = await request.put('/index.php/apps/notes/api/v1/settings', {
		headers: apiHeaders(),
		data: { noteMode: mode },
	})
	expect(response.ok(), `switching to the ${mode} editor`).toBeTruthy()
}

/**
 * Store a set of smart categories, replacing whatever was there.
 *
 * Specs that are not about making one start from stored records, so that a
 * fault in the dialog cannot turn every other spec red at once.
 *
 * @see onOwnContext for why these calls do not use the page's own context
 * @param categories The records to store
 */
export async function setSmartCategories(categories: unknown[]): Promise<void> {
	return onOwnContext(async (request) => {
		const written = await request.put('/index.php/apps/notes/settings', {
			// without this the settings route answers 412 and nothing changes
			headers: { ...apiHeaders(), 'OCS-APIRequest': 'true' },
			data: { smartCategories: categories },
		})
		expect(written.ok(), 'storing the smart categories').toBeTruthy()
	})
}

/**
 * Set which navigation sections are collapsed, replacing whatever was there.
 *
 * Collapsing is stored in the settings, so it outlives a test unless it is put
 * back - one spec collapsing a section would otherwise hide rows a later one
 * expects to see.
 *
 * @see onOwnContext for why these calls do not use the page's own context
 * @param sections The sections to store as collapsed
 */
export async function setCollapsedSections(sections: string[]): Promise<void> {
	return onOwnContext(async (request) => {
		const written = await request.put('/index.php/apps/notes/settings', {
			headers: { ...apiHeaders(), 'OCS-APIRequest': 'true' },
			data: { collapsedSections: sections },
		})
		expect(written.ok(), 'storing the collapsed sections').toBeTruthy()
	})
}

export function currentNoteId(page: Page): number | null {
	const match = page.url().match(/\/note\/(\d+)(?:\?.*)?$/)
	return match ? Number(match[1]) : null
}

export function newNoteButton(page: Page): Locator {
	return page.getByRole('button', { name: 'New note', exact: true })
}

export function noteRow(page: Page, noteId: number): Locator {
	return page.locator(`a[href$="/note/${noteId}"], a[href*="/note/${noteId}?"]`).first()
		.locator('xpath=ancestor::li[1]')
}

/**
 * Wait until the list shows a note under the title just typed into it.
 *
 * The rich editor's file is written by the Text app rather than by Notes, and
 * a note is retitled from the file, so the title in the list can lag several
 * seconds behind the typing.
 *
 * @param page The page under test
 * @param noteId The note that was typed into
 * @param title The title it should end up under
 */
export async function expectTitled(page: Page, noteId: number, title: string): Promise<void> {
	await expect(noteRow(page, noteId)).toContainText(title, { timeout: 20000 })
}

export async function openNoteActions(page: Page, noteId: number): Promise<Locator> {
	const row = noteRow(page, noteId)
	await row.hover()
	await row.locator('.action-item__menutoggle').click()
	return row
}

export async function waitForNoteRoute(page: Page, previousNoteId: number | null): Promise<number> {
	await expect.poll(() => currentNoteId(page)).not.toBe(previousNoteId)

	const noteId = currentNoteId(page)
	if (noteId === null || noteId === previousNoteId) {
		throw new Error('Expected to navigate to a note route')
	}

	return noteId
}

/**
 * Remove every note of the logged in user, so the app lands on the welcome screen.
 *
 * @param page The page object to use
 */
export async function deleteAllNotes(page: Page): Promise<void> {
	const headers = apiHeaders()

	const response = await page.request.get('/index.php/apps/notes/api/v1/notes', { headers })
	expect(response.ok()).toBeTruthy()

	for (const note of await response.json()) {
		const deletion = await page.request.delete(`/index.php/apps/notes/api/v1/notes/${note.id}`, { headers })
		expect(deletion.ok(), `deleting note ${note.id}`).toBeTruthy()
	}

	await removeCategoryFolders()
}

export async function createNote(page: Page, title: string): Promise<number> {
	const previousNoteId = currentNoteId(page)
	await newNoteButton(page).click()
	const noteId = await waitForNoteRoute(page, previousNoteId)

	const editor = new NoteEditor(page)
	await editor.type(title)
	await editor.expectText(title)

	return noteId
}

/**
 * Create a note straight through the API, skipping the editor.
 *
 * The title has to be explicit: given only content, the API files the note as
 * "New note", which no search for its text would ever find.
 *
 * @param page The page whose request context (and session) to use
 * @param category The category to file it in
 * @param title The note's title
 * @param body Text to put under the title
 */
export async function createNoteViaApi(page: Page, category: string, title: string, body = ''): Promise<number> {
	const user = process.env.NC_USER ?? 'admin'
	const password = process.env.NC_PASS ?? 'admin'
	const headers = { Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` }
	const response = await page.request.post('/index.php/apps/notes/api/v1/notes', {
		headers,
		data: { category, title, content: `# ${title}\n\n${body}` },
	})
	expect(response.ok(), `creating note in "${category}"`).toBeTruthy()
	return (await response.json() as { id: number }).id
}
