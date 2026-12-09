# SPDX-License-Identifier: Apache-2.0
"""The Ottie Python SDK: durable automation flows across web, desktop and APIs (PH1-T01).

from ottie import Runtime, secret, step, web, workflow

@step("submit", retry="never")
def submit(page, invoice):
    page.locator("id=invoice-number").fill(invoice["number"])
    page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"))
    page.locator("role=button[name='Submit Invoice']").click()
    return page.locator("id=submission-status").text_content()

@workflow("finance.submit-invoice")
def submit_invoice(invoice):
    return submit(web.open(invoice["portal"]), invoice)

with Runtime(project="acme-finance") as runtime:
    print(runtime.run(submit_invoice, {"portal": url, "number": "INV-1"}, run_id="inv-1"))
"""

from ._ai import Classified, Extracted
from ._errors import (
    ActionFailedError,
    AiOutputError,
    DriverUnavailableError,
    InputMismatchError,
    InputValidationError,
    KernelError,
    KernelNotFoundError,
    LlmUnavailableError,
    LocatorTimeoutError,
    LowConfidenceError,
    ModelCallBudgetError,
    NotInWorkflowError,
    OttieError,
    PostConditionError,
    StrictModeViolationError,
)
from ._kernel import PROTOCOL_VERSION, AsyncKernelProcess, KernelProcess, Transport
from ._library import AsyncLibraryApp, AsyncLibraryPage, LibraryApp, LibraryPage, desktop, web
from ._protocol import ActionRequest, RunEvent, RunEventSummary, RunIdentity
from ._runtime import (
    AsyncRuntime,
    Completed,
    Failed,
    FlowContext,
    Lockfile,
    Paused,
    RunOutcome,
    Runtime,
    StepContext,
    Workflow,
    secret,
    secrets,
    workflow,
)
from ._steps import flow_context, step, step_context
from ._targets import DesktopApp, Locator, SecretRef, WebPage

__all__ = [
    "PROTOCOL_VERSION",
    "ActionFailedError",
    "ActionRequest",
    "AiOutputError",
    "AsyncKernelProcess",
    "AsyncLibraryApp",
    "AsyncLibraryPage",
    "AsyncRuntime",
    "Classified",
    "Completed",
    "DesktopApp",
    "DriverUnavailableError",
    "Extracted",
    "Failed",
    "FlowContext",
    "InputMismatchError",
    "InputValidationError",
    "KernelError",
    "KernelNotFoundError",
    "KernelProcess",
    "LibraryApp",
    "LibraryPage",
    "LlmUnavailableError",
    "Lockfile",
    "Locator",
    "LocatorTimeoutError",
    "LowConfidenceError",
    "ModelCallBudgetError",
    "NotInWorkflowError",
    "Paused",
    "PostConditionError",
    "RunEvent",
    "RunEventSummary",
    "RunIdentity",
    "RunOutcome",
    "Runtime",
    "SecretRef",
    "StepContext",
    "StrictModeViolationError",
    "OttieError",
    "Transport",
    "WebPage",
    "Workflow",
    "secrets",
    "desktop",
    "web",
    "flow_context",
    "secret",
    "step",
    "step_context",
    "workflow",
]
