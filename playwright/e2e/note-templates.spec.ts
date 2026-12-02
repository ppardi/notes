/**
 * SPDX-FileCopyrightText: 2026 Nextcloud GmbH and Nextcloud contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Locator, Page, TestInfo } from '@playwright/test'

import { expect, test } from '@playwright/test'
import { login } from '../support/login.ts'
import { createNoteViaRequest, currentNoteId, newNoteButton, uniqueTitle, waitForNoteRoute } from '../support/note.ts'
import { NoteEditor } from '../support/sections/NoteEditor.ts'
import { removeTemplates, stubNoTemplates, stubTemplate } from '../support/templates.ts'

function templatePicker(page: Page): Locator {
	return page.getByRole('dialog').filter({ has: page.locator('.template-picker__list') })
}

async function openNotes(page: Page): Promise<void> {
	await page.goto('/index.php/apps/notes/')
	await expect(newNoteButton(page)).toBeVisible()
}

function templateContent(testInfo: TestInfo): string {
	return `# ${uniqueTitle('template', testInfo)}\n\n- [ ] Prepare the agenda`
}

/**
 * Waiting for the editor keeps the assertion on its value rather than on the
 * rendered text, which drops the line breaks.
 */
async function expectNoteContent(page: Page, content: string): Promise<void> {
	const editor = new NoteEditor(page)
	await expect(editor.el).toBeVisible()

	if (await editor.codeMirror.count() > 0) {
		await editor.expectText(content)
		return
	}

	/* The rich editor renders the markdown rather than showing it, so the
	   markup itself is never on the page: this asks for the words. */
	if (content === '') {
		await expect.poll(async () => (await editor.surface.innerText()).trim()).toBe('')
		return
	}
	for (const line of content.split('\n')) {
		const words = line.replace(/^[#\s\-[\]x]+/, '').trim()
		if (words !== '') {
			await expect(editor.surface).toContainText(words)
		}
	}
}

test.describe('Note templates', () => {
	test.beforeEach(async ({ page }) => {
		await login(page)
	})

	test.afterEach(async ({ request }) => {
		await removeTemplates(request)
	})

	test('creates a note right away when there are no templates', async ({ page }) => {
		await stubNoTemplates(page)
		await openNotes(page)

		const previousNoteId = currentNoteId(page)
		await newNoteButton(page).click()
		await waitForNoteRoute(page, previousNoteId)

		await expect(templatePicker(page)).toHaveCount(0)
	})

	test('creates a note from a template', async ({ page, request }, testInfo: TestInfo) => {
		const content = templateContent(testInfo)
		const label = await stubTemplate(page, request, content)
		await openNotes(page)

		const previousNoteId = currentNoteId(page)
		await newNoteButton(page).click()

		const picker = templatePicker(page)
		await expect(picker).toBeVisible()

		/* One tap makes the note: there is no choice to confirm afterwards. */
		await expect(picker.getByRole('button', { name: 'Create note' })).toHaveCount(0)
		await picker.getByRole('button', { name: label }).click()

		await waitForNoteRoute(page, previousNoteId)
		await expect(picker).toHaveCount(0)
		await expectNoteContent(page, content)
	})

	test('creates a blank note from the picker', async ({ page, request }, testInfo: TestInfo) => {
		await stubTemplate(page, request, templateContent(testInfo))
		await openNotes(page)

		const previousNoteId = currentNoteId(page)
		await newNoteButton(page).click()

		const picker = templatePicker(page)
		await expect(picker).toBeVisible()

		/* The blank card is the one that was selected by default before, and it
		   has to make a note on its own tap like any other. */
		await picker.getByRole('button', { name: 'Blank note' }).click()

		await waitForNoteRoute(page, previousNoteId)
		await expectNoteContent(page, '')
	})

	test('shows a thumbnail for a template the endpoint reports no preview URL for', async ({ page, request }, testInfo: TestInfo) => {
		// a 1x1 gif, so the card keeps the thumbnail instead of falling back to
		// the icon the way it does when a preview cannot be loaded
		await page.route('**/core/preview*', (route) => route.fulfill({
			contentType: 'image/gif',
			body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
		}))

		await stubTemplate(page, request, templateContent(testInfo), { hasPreview: true })
		await openNotes(page)

		await newNoteButton(page).click()

		const picker = templatePicker(page)
		await expect(picker).toBeVisible()

		// only the template claims a preview, the blank note keeps its icon
		const thumbnail = picker.locator('.template-picker__preview:not(.template-picker__preview--icon) .template-picker__image')
		await expect(thumbnail).toHaveCount(1)

		// the URL has to be built from the file id, as the endpoint reports none
		await expect(thumbnail).toHaveAttribute('src', /\/core\/preview\?fileId=\d+&x=256&y=256&a=1$/)
	})

	/* The button that opens the picker is in the note list, which on a phone is
	   the whole screen: the picker has to reach the screen the button is on. */
	test.describe('on a phone', () => {
		test.use({ viewport: { width: 390, height: 844 } })

		/* The app opens the note it was last on, and a phone shows either that
		   note or the list, so reaching the button means going back first. */
		async function showTheList(page: Page): Promise<void> {
			await page.goto('/index.php/apps/notes/')
			await page.waitForTimeout(500)
			if (!await newNoteButton(page).isVisible().catch(() => false)) {
				await page.locator('.app-content-wrapper button.button-vue').first().click()
			}
			await expect(newNoteButton(page)).toBeVisible()
		}

		test('offers the picker on the screen the button is on', async ({ page, request }, testInfo: TestInfo) => {
			await createNoteViaRequest('', uniqueTitle('phone-picker', testInfo), 'something to land on')
			await stubTemplate(page, request, templateContent(testInfo))
			await showTheList(page)

			await newNoteButton(page).click()

			await expect(templatePicker(page)).toBeVisible()
		})
	})

	test('keeps the note untouched when the picker is cancelled', async ({ page, request }, testInfo: TestInfo) => {
		await stubTemplate(page, request, templateContent(testInfo))
		await openNotes(page)

		const previousNoteId = currentNoteId(page)
		await newNoteButton(page).click()

		const picker = templatePicker(page)
		await expect(picker).toBeVisible()
		await picker.getByRole('button', { name: 'Cancel' }).click()

		await expect(picker).toHaveCount(0)
		expect(currentNoteId(page)).toBe(previousNoteId)
	})
})
