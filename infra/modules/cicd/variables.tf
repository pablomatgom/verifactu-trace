variable "project_name" {
  description = "Name of the project; it prefixes the name of every resource."
  type        = string
}

variable "aws_region" {
  description = "Region of the infrastructure."
  type        = string
}

variable "github_repository" {
  description = "Repository whose workflows can assume the role, as owner/name."
  type        = string
}

variable "github_branch" {
  description = "Branch whose workflows can assume the role. A workflow of any other branch is refused."
  type        = string
  default     = "main"
}

variable "state_bucket" {
  description = "Bucket with the Terraform state. The role reads the state and takes the lock."
  type        = string
}

variable "state_key" {
  description = "Object of the bucket that holds the state."
  type        = string
}
